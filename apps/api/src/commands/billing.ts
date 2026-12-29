/**
 * Billing commands behind the platform console (F11) and the provider webhook.
 * What the owners hear of them goes through the outbox, in the same transaction.
 */
import { appendEvent, insertInvoice, numberInvoice, remindOfGrace, runGraceCheck as graceCheck, taxRateOf } from "@repo/commands";
import {
  addStorageQuota,
  and,
  auditLogs,
  billingPaymentAttempts,
  billingReceipts,
  workspaceBillingProfiles,
  eq,
  generateId,
  gt,
  inArray,
  invoiceCanLock,
  invoiceLocksAt,
  isNull,
  lt,
  not,
  or,
  outboxEvents,
  workspaceInvoices,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { BYTES_PER_GB_DECIMAL, type BillingProviderName, type InvoicePaymentMethod, type PaymentAttemptOutcome } from "@repo/shared";
import { buildWorkspaceAppUrl, type DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import type { AuditSource } from "./support.js";
import { workspaces as workspaceCommands } from "./workspaces.js";

/** An invoice a platform admin writes by hand. */
export interface NewInvoice {
  readonly amountCents: number;
  readonly currency: string;
  readonly provider: BillingProviderName;
  readonly dueAt?: string;
  readonly domainConfig: Pick<DomainConfig, "appUrl" | "rootDomain">;
  readonly audit: AuditSource;
  readonly metadata?: Record<string, unknown>;
}

/** An invoice as its workspace reads it: not why it was voided, nor the payment's reference or who recorded it. */
export const INVOICE_COLUMNS = {
  id: workspaceInvoices.id,
  workspaceId: workspaceInvoices.workspaceId,
  provider: workspaceInvoices.provider,
  externalId: workspaceInvoices.externalId,
  amountCents: workspaceInvoices.amountCents,
  currency: workspaceInvoices.currency,
  status: workspaceInvoices.status,
  dueAt: workspaceInvoices.dueAt,
  graceUntil: workspaceInvoices.graceUntil,
  paidAt: workspaceInvoices.paidAt,
  paymentMethod: workspaceInvoices.paymentMethod,
  storageGb: workspaceInvoices.storageGb,
  createdAt: workspaceInvoices.createdAt,
  kind: workspaceInvoices.kind,
  periodStart: workspaceInvoices.periodStart,
  periodEnd: workspaceInvoices.periodEnd,
  number: workspaceInvoices.number,
};

/** A workspace may have this many storage invoices awaiting payment. */
export const OPEN_STORAGE_INVOICE_LIMIT = 3;

/** The workspace's billing page: where a payer's browser comes back to. */
export async function billingPageOf(repo: ScopedRepository, domainConfig: Pick<DomainConfig, "appUrl" | "rootDomain">): Promise<string> {
  const [workspace] = await repo.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, repo.workspaceId)).limit(1);
  if (!workspace) throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
  return `${buildWorkspaceAppUrl(workspace.slug, domainConfig)}/billing`;
}

export const invoiceRow = async (repo: ScopedRepository, invoiceId: string) => {
  const [invoice] = await repo.select(INVOICE_COLUMNS).from(workspaceInvoices).where(eq(workspaceInvoices.id, invoiceId)).limit(1);
  if (!invoice) throw new ApiHttpError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
  return invoice;
};

/** The audit row of a new invoice, in its transaction. */
export const auditNewInvoice = (tx: ScopedRepository, audit: AuditSource, action: string, invoiceId: string, metadata: Record<string, unknown>) =>
  tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: audit.actorUserId,
    action,
    targetType: "invoice",
    targetId: invoiceId,
    ipAddress: audit.ipAddress ?? null,
    userAgent: audit.userAgent ?? null,
    metadata,
  });

/**
 * An invoice typed in by a platform admin: the amount is the total. It makes no
 * payment page; the owner presses Pay. The invoice, its audit row and the stored
 * response commit together.
 */
export async function createInvoice(repo: ScopedRepository, input: NewInvoice, complete: Complete) {
  const billingPage = await billingPageOf(repo, input.domainConfig);
  return repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const invoice = await insertInvoice(tx, {
      kind: "plan",
      currency: input.currency,
      provider: input.provider,
      charges: [{ kind: "manual", description: "Invoice from support", quantity: 1, amountCents: input.amountCents, detail: {} }],
      taxRateBp: 0,
      ...(input.dueAt ? { dueAt: new Date(input.dueAt) } : {}),
    });
    await auditNewInvoice(tx, input.audit, "billing.invoice_created", invoice.id, {
      amountCents: input.amountCents,
      currency: input.currency,
      provider: input.provider,
      ...input.metadata,
    });
    await numberInvoice(tx, invoice.id);
    const body = { invoice: await invoiceRow(tx, invoice.id), checkoutUrl: billingPage };
    await complete(tx, body);
    return body;
  });
}

/**
 * The owner's order for extra storage, at the plan's price per GB, written and
 * not yet numbered. The caller's transaction holds the workspace row, so the
 * limit counts every purchase.
 */
export async function orderStorage(tx: ScopedRepository, gigabytes: number, provider: BillingProviderName, audit: AuditSource): Promise<string> {
  const { amountCents, currency, pricePerGbCents } = await storagePrice(tx, gigabytes);
  const unpaid = await tx
    .select({ id: workspaceInvoices.id })
    .from(workspaceInvoices)
    .where(and(eq(workspaceInvoices.kind, "storage"), inArray(workspaceInvoices.status, ["open", "overdue"])));
  if (unpaid.length >= OPEN_STORAGE_INVOICE_LIMIT) {
    throw new ApiHttpError(
      409,
      "STORAGE_INVOICE_LIMIT",
      `You have ${OPEN_STORAGE_INVOICE_LIMIT} unpaid storage invoices. Pay one, or contact support, before buying more.`,
    );
  }
  const taxRateBp = await taxRateOf(tx);
  const invoice = await insertInvoice(tx, {
    kind: "storage",
    currency,
    provider,
    storageGb: gigabytes,
    charges: [{ kind: "storage", description: `${gigabytes} GB of extra storage`, quantity: gigabytes, amountCents, detail: { pricePerGbCents } }],
    taxRateBp,
  });
  await auditNewInvoice(tx, audit, "billing.storage_purchase_requested", invoice.id, {
    amountCents: invoice.amountCents,
    currency,
    provider,
    gigabytes,
    pricePerGbCents,
  });
  return invoice.id;
}

/** What the workspace's plan costs; 409 until the platform has priced it. */
export async function planPrice(repo: ScopedRepository) {
  const [workspace] = await repo
    .select({ planConfig: workspaces.planConfig })
    .from(workspaces)
    .where(eq(workspaces.id, repo.workspaceId))
    .limit(1);
  const plan = workspace?.planConfig;
  if (!plan?.priceCents) {
    throw new ApiHttpError(
      409,
      "PLAN_PRICE_NOT_SET",
      "Your plan has no price yet. Contact support to arrange payment.",
    );
  }
  return { amountCents: plan.priceCents, currency: plan.currency ?? "USD", tierName: plan.tierName };
}

/** What `gigabytes` of extra storage cost; 409 until the platform has priced it. */
export async function storagePrice(repo: ScopedRepository, gigabytes: number) {
  const [workspace] = await repo
    .select({ planConfig: workspaces.planConfig })
    .from(workspaces)
    .where(eq(workspaces.id, repo.workspaceId))
    .limit(1);
  const plan = workspace?.planConfig;
  if (!plan?.storagePricePerGbCents) {
    throw new ApiHttpError(
      409,
      "STORAGE_PRICE_NOT_SET",
      "Extra storage has no price yet. Contact support to add it.",
    );
  }
  return {
    amountCents: gigabytes * plan.storagePricePerGbCents,
    currency: plan.currency ?? "USD",
    pricePerGbCents: plan.storagePricePerGbCents,
  };
}

export const BILLING = { kind: "system", id: "billing" } as const;

/**
 * Reminds the owners of the open plan invoices that are not due yet, once for each number of days left.
 * Storage is optional: an unpaid storage invoice is never chased or locks anyone.
 */
async function remindOfOpenInvoices(tx: ScopedRepository): Promise<void> {
  const open = await tx
    .select({ id: workspaceInvoices.id, dueAt: workspaceInvoices.dueAt })
    .from(workspaceInvoices)
    .where(and(eq(workspaceInvoices.status, "open"), invoiceCanLock(), gt(workspaceInvoices.dueAt, new Date())))
    .orderBy(workspaceInvoices.id);
  const reminders = await tx
    .select({ invoiceId: outboxEvents.aggregateId, daysLeft: outboxEvents.aggregateSeq })
    .from(outboxEvents)
    .where(and(eq(outboxEvents.type, "billing.payment_due"), inArray(outboxEvents.aggregateId, open.map((invoice) => invoice.id))));
  for (const { id: invoiceId, dueAt } of open) {
    const daysLeft = Math.ceil((dueAt.getTime() - Date.now()) / 86_400_000);
    if (reminders.some((sent) => sent.invoiceId === invoiceId && sent.daysLeft === daysLeft)) continue;
    // Invoices have no `event_seq`; the days left tell their reminders apart.
    await appendEvent(tx, { type: "billing.payment_due", aggregate: { id: invoiceId, seq: daysLeft }, actor: BILLING, payload: { invoiceId, daysLeft } });
  }
}

/**
 * Past the grace period, marks plan invoices overdue and locks the workspace
 * (§4.4); reminds the owners of the others. In one transaction.
 */
export async function runGraceCheck(repo: ScopedRepository, audit: AuditSource) {
  return repo.transaction(async (tx) => {
    // Checks of one workspace take turns, or two would both remind; a payment waits for the whole of one.
    await lockWorkspace(tx);
    await remindOfOpenInvoices(tx);
    // The one grace check, shared with the worker, overdue invoices included.
    const { transitionedToReadOnly, overdueCount } = await graceCheck(tx, audit);
    await remindOfGrace(tx);
    return { transitionedToReadOnly, overdueCount };
  });
}

export interface PaymentEvent {
  readonly eventId: string;
  readonly invoiceId: string;
  readonly amountCents: number;
  readonly currency: string;
  /** The payment page it came through; `paymentId` is the provider's, from its signed message. */
  readonly attempt?: { readonly id: string; readonly paymentId: string | null };
  /** Typed in by a platform admin; absent for the provider's own event. */
  readonly recorded?: {
    readonly method: InvoicePaymentMethod;
    readonly reference: string | null;
    readonly paidAt: Date;
    readonly audit: AuditSource;
  };
}

export type PaymentResult =
  | { readonly outcome: "mismatch" | "already_paid" }
  | { readonly outcome: "paid"; readonly storageGb: number | null; readonly restored: boolean };

// FOR NO KEY UPDATE (§6.6): payments take turns per workspace; tenant inserts
// (key-share locks on the workspace row) are not blocked meanwhile.
export const lockWorkspace = (tx: ScopedRepository) =>
  tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).for("no key update");

/** Who sells. A receipt keeps it as it was on the day. */
const SELLER = { name: "Codec Studio" };

/** The receipt of a paid invoice, with the buyer's details as they are now. */
async function issueReceipt(tx: ScopedRepository, invoiceId: string): Promise<void> {
  const [workspace] = await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).limit(1);
  const [profile] = await tx.select().from(workspaceBillingProfiles).limit(1);
  const buyer = {
    name: profile?.legalName || workspace!.name,
    address: profile?.address ?? "",
    country: profile?.country ?? "",
    taxNumber: profile?.taxNumber ?? "",
  };
  await tx.insert(billingReceipts).values({ id: generateId(), invoiceId, number: await tx.nextDocumentNumber("RCT"), seller: SELLER, buyer });
}

/**
 * `invoice.paid`, by the provider or as an admin recorded it, in one transaction: the invoice is marked paid once, its
 * storage is added once, and an overdue lock lifts when nothing else is owed.
 * A different amount or currency changes nothing but the audit log.
 */
export async function confirmPayment(repo: ScopedRepository, event: PaymentEvent): Promise<PaymentResult> {
  const { recorded } = event;
  return repo.transaction(async (tx) => {
    // Payments for one workspace take turns, so "nothing else is owed" is exact.
    await lockWorkspace(tx);
    const [invoice] = await tx
      .select()
      .from(workspaceInvoices)
      .where(eq(workspaceInvoices.id, event.invoiceId))
      .limit(1);
    if (!invoice) throw new ApiHttpError(404, "INVOICE_NOT_FOUND", "Invoice not found.");

    const audit = (action: string, metadata: Record<string, unknown>) =>
      tx.insert(auditLogs).values({
        id: generateId(),
        actorUserId: recorded?.audit.actorUserId ?? null,
        action,
        targetType: "invoice",
        targetId: invoice.id,
        ipAddress: recorded?.audit.ipAddress ?? null,
        userAgent: recorded?.audit.userAgent ?? null,
        metadata: { eventId: event.eventId, ...metadata, ...(recorded ? {} : { actor: BILLING }) },
      });

    // Whatever the money did, the page it came through is used up.
    const settle = async (outcome: PaymentAttemptOutcome) => {
      if (!event.attempt) return;
      await tx
        .update(billingPaymentAttempts)
        .set({
          status: "succeeded",
          outcome: recorded && outcome === "applied" ? "recorded" : outcome,
          externalPaymentId: event.attempt.paymentId,
          failureCode: null,
          // Money that did not fit is listed again, whatever note closed the page before.
          ...(outcome === "applied" ? {} : { resolvedAt: null, resolvedById: null, resolutionNote: null }),
        })
        .where(eq(billingPaymentAttempts.id, event.attempt.id));
    };

    if (
      event.amountCents !== invoice.amountCents ||
      event.currency.toUpperCase() !== invoice.currency.toUpperCase()
    ) {
      await audit("billing.payment_mismatch", {
        expected: { amountCents: invoice.amountCents, currency: invoice.currency },
        received: { amountCents: event.amountCents, currency: event.currency },
      });
      await settle("mismatch");
      return { outcome: "mismatch" };
    }

    const [paid] = await tx
      .update(workspaceInvoices)
      .set({
        status: "paid",
        paidAt: recorded?.paidAt ?? new Date(),
        paymentMethod: recorded?.method ?? "provider",
        paymentReference: recorded?.reference ?? null,
        recordedById: recorded?.audit.actorUserId ?? null,
      })
      .where(and(eq(workspaceInvoices.id, invoice.id), not(eq(workspaceInvoices.status, "paid"))))
      .returning();
    if (!paid) {
      // Paid by bank transfer and at the provider too, say: someone has to give one of them back.
      await audit("billing.payment_duplicate", { amountCents: event.amountCents, currency: event.currency, paidBy: invoice.paymentMethod });
      await settle("duplicate");
      return { outcome: "already_paid" };
    }
    await settle("applied");
    if (paid.storageGb) await addStorageQuota(tx, paid.storageGb * BYTES_PER_GB_DECIMAL);
    // Also one paid after it was waived or voided: the money came.
    if (paid.kind === "setup") {
      const [row] = await tx.select({ rowVersion: workspaces.rowVersion }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).limit(1);
      await tx.updateVersioned(workspaces, { id: tx.workspaceId, expectedRowVersion: row!.rowVersion, set: { setupFeeStatus: "paid", updatedAt: new Date() } });
    }
    // Real money for an order the stale-invoice job voided is honoured (B7 Q3); the one audit row says so.
    await audit(recorded ? "billing.payment_recorded" : "billing.invoice_paid", {
      amountCents: paid.amountCents,
      ...(recorded ? { currency: paid.currency, method: recorded.method, reference: recorded.reference } : {}),
      storageGb: paid.storageGb,
      previousStatus: invoice.status,
      nextStatus: "paid",
      ...(invoice.status === "void" ? { paidAfterVoid: true } : {}),
    });

    const stillOwed = await tx
      .select({ id: workspaceInvoices.id })
      .from(workspaceInvoices)
      .where(
        and(
          invoiceCanLock(),
          or(
            // One whose payment failed counts at once (F11), unless a platform admin gave it more time.
            and(eq(workspaceInvoices.status, "overdue"), isNull(workspaceInvoices.graceUntil)),
            and(inArray(workspaceInvoices.status, ["open", "overdue"]), lt(invoiceLocksAt(), new Date())),
          ),
        ),
      )
      .limit(1);
    const { before, after } = await workspaceCommands.runSystemBillingCommands(
      tx,
      (row) => {
        if (stillOwed.length > 0) return [];
        const overdueLock = row.status === "read_only" && row.lockSource === "overdue";
        return row.status === "past_due" || overdueLock ? ["record_payment"] : [];
      },
      { actorUserId: null, ...recorded?.audit, action: "workspace.payment_recorded", metadata: { eventId: event.eventId, ...(recorded ? {} : { actor: BILLING }) } },
    );
    const restored = before.status === "read_only" && after.status === "active";
    await appendEvent(tx, {
      type: "billing.payment_confirmed",
      aggregate: { id: paid.id, seq: 0 },
      actor: BILLING,
      payload: { invoiceId: paid.id, storageGb: paid.storageGb, restored },
    });
    // Last: it takes the number counter, which every payment queues for.
    await issueReceipt(tx, paid.id);
    return { outcome: "paid", storageGb: paid.storageGb, restored };
  });
}

/**
 * `invoice.payment_failed`: an open plan invoice goes overdue and the workspace
 * past due. Storage is optional, so its invoice simply stays open.
 */
export async function failPayment(repo: ScopedRepository, eventId: string, invoiceId: string) {
  return repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const [overdue] = await tx
      .update(workspaceInvoices)
      .set({ status: "overdue" })
      .where(
        and(
          eq(workspaceInvoices.id, invoiceId),
          eq(workspaceInvoices.status, "open"),
          invoiceCanLock(),
        ),
      )
      .returning({ id: workspaceInvoices.id });
    if (!overdue) return false;
    // Stays writable while past due; the grace check locks it later.
    await workspaceCommands.runSystemBillingCommands(
      tx,
      (row) => (row.status === "active" ? ["mark_past_due"] : []),
      { actorUserId: null, action: "workspace.past_due", metadata: { eventId, invoiceId, actor: BILLING } },
    );
    await appendEvent(tx, { type: "billing.payment_failed", aggregate: { id: invoiceId, seq: 0 }, actor: BILLING, payload: { invoiceId } });
    return true;
  });
}
