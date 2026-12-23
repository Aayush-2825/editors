/**
 * Billing commands behind the platform console (F11) and the provider webhook.
 * What the owners hear of them goes through the outbox, in the same transaction.
 */
import { getBillingProvider } from "@repo/billing";
import { appendEvent, remindOfGrace, runGraceCheck as graceCheck } from "@repo/commands";
import {
  addStorageQuota,
  and,
  auditLogs,
  eq,
  generateId,
  gt,
  inArray,
  invoiceLocksAt,
  isNotNull,
  isNull,
  lt,
  not,
  or,
  outboxEvents,
  workspaceInvoices,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { BYTES_PER_GB_DECIMAL, type BillingProviderName, type InvoicePaymentMethod } from "@repo/shared";
import { buildWorkspaceAppUrl, type DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import type { AuditSource } from "./support.js";
import { workspaces as workspaceCommands } from "./workspaces.js";

export interface NewInvoice {
  readonly amountCents: number;
  readonly currency: string;
  readonly provider: BillingProviderName;
  readonly dueAt?: string;
  /** The provider returns the payer to this workspace's billing page. */
  readonly domainConfig: Pick<DomainConfig, "appUrl" | "rootDomain">;
  readonly audit: AuditSource;
  readonly metadata?: Record<string, unknown>;
  /** A storage purchase: the GB the invoice buys. */
  readonly storageGb?: number;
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
};

/** A workspace may have this many storage invoices awaiting payment. */
export const OPEN_STORAGE_INVOICE_LIMIT = 3;

/**
 * The invoice, its audit row and the stored idempotent response commit
 * together. Payment is confirmed only by the provider webhook.
 */
export async function createInvoice(repo: ScopedRepository, input: NewInvoice, complete: Complete) {
  const [workspace] = await repo
    .select({ name: workspaces.name, slug: workspaces.slug })
    .from(workspaces)
    .where(eq(workspaces.id, repo.workspaceId))
    .limit(1);
  if (!workspace) throw new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");

  const billingPage = `${buildWorkspaceAppUrl(workspace.slug, input.domainConfig)}/billing`;
  const session = await getBillingProvider(input.provider).createCheckoutSession({
    workspaceId: repo.workspaceId,
    workspaceName: workspace.name,
    amountCents: input.amountCents,
    currency: input.currency,
    successUrl: billingPage,
    cancelUrl: billingPage,
  });

  return repo.transaction(async (tx) => {
    if (input.storageGb) {
      // Purchases take turns on the workspace row, so the limit counts them all.
      await tx
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.id, repo.workspaceId))
        .for("no key update");
      const unpaid = await tx
        .select({ id: workspaceInvoices.id })
        .from(workspaceInvoices)
        .where(
          and(isNotNull(workspaceInvoices.storageGb), inArray(workspaceInvoices.status, ["open", "overdue"])),
        );
      if (unpaid.length >= OPEN_STORAGE_INVOICE_LIMIT) {
        throw new ApiHttpError(
          409,
          "STORAGE_INVOICE_LIMIT",
          `You have ${OPEN_STORAGE_INVOICE_LIMIT} unpaid storage invoices. Pay one, or contact support, before buying more.`,
        );
      }
    }
    const [created] = await tx
      .insert(workspaceInvoices)
      .values({
        id: generateId(),
        provider: input.provider,
        externalId: session.externalId,
        amountCents: input.amountCents,
        currency: input.currency,
        status: "open",
        storageGb: input.storageGb ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : new Date(Date.now() + 7 * 86_400_000),
      })
      .returning(INVOICE_COLUMNS);
    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: input.audit.actorUserId,
      action: input.storageGb ? "billing.storage_purchase_requested" : "billing.invoice_created",
      targetType: "invoice",
      targetId: created!.id,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      metadata: {
        amountCents: input.amountCents,
        currency: input.currency,
        provider: input.provider,
        ...(input.storageGb ? { gigabytes: input.storageGb } : {}),
        ...input.metadata,
      },
    });
    const body = { invoice: created!, checkoutUrl: session.checkoutUrl };
    await complete(tx, body);
    return body;
  });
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
    .where(and(eq(workspaceInvoices.status, "open"), isNull(workspaceInvoices.storageGb), gt(workspaceInvoices.dueAt, new Date())))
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

    if (
      event.amountCents !== invoice.amountCents ||
      event.currency.toUpperCase() !== invoice.currency.toUpperCase()
    ) {
      await audit("billing.payment_mismatch", {
        expected: { amountCents: invoice.amountCents, currency: invoice.currency },
        received: { amountCents: event.amountCents, currency: event.currency },
      });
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
      return { outcome: "already_paid" };
    }
    if (paid.storageGb) await addStorageQuota(tx, paid.storageGb * BYTES_PER_GB_DECIMAL);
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
          isNull(workspaceInvoices.storageGb),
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
          isNull(workspaceInvoices.storageGb),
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
