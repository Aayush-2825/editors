/**
 * What a platform admin does to an invoice, and to the setup fee (B7b). Every
 * command locks the workspace row before the invoice (§6.6), as a payment does,
 * and answers the workspace as it then is.
 */
import { toWorkspaceWire } from "../lib/media-wire.js";
import type { PaymentProviders } from "@repo/billing";
import { appendEvent, closeLivePage } from "@repo/commands";
import { auditLogs, billingPaymentAttempts, eq, generateId, invoiceLocksAt, workspaceInvoices, workspaces, type ScopedRepository } from "@repo/db";
import type { ExtendGraceInput, RecordPaymentInput, RecordSetupFeeInput, VoidInvoiceInput } from "@repo/shared";
import { randomUUID } from "node:crypto";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { refuseWhileSetupInvoiced } from "./billing-console.js";
import { BILLING, confirmPayment, lockWorkspace } from "./billing.js";
import { paymentInProgress, providerUnavailable } from "./checkout.js";
import { versioned, type AuditSource } from "./support.js";

interface AdminAudit extends AuditSource {
  readonly actorUserId: string;
}

const workspaceGone = () => new ApiHttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found.");
const notPayable = () => new ApiHttpError(409, "INVOICE_NOT_PAYABLE", "This invoice is already paid or void.");

async function workspaceNow(tx: ScopedRepository) {
  const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, tx.workspaceId)).limit(1);
  if (!workspace) throw workspaceGone();
  return workspace;
}

/** The invoice as it is once the workspace row is held, so nothing else is changing it. */
async function lockInvoice(tx: ScopedRepository, invoiceId: string) {
  await lockWorkspace(tx);
  const [row] = await tx
    .select({ invoice: workspaceInvoices, locksAt: invoiceLocksAt() })
    .from(workspaceInvoices)
    .where(eq(workspaceInvoices.id, invoiceId))
    .limit(1);
  if (!row) throw new ApiHttpError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
  return { ...row.invoice, locksAt: new Date(row.locksAt), unpaid: row.invoice.status === "open" || row.invoice.status === "overdue" };
}

const audited = (tx: ScopedRepository, audit: AdminAudit, action: string, target: { type: "invoice" | "workspace"; id: string }, metadata: Record<string, unknown>) =>
  tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: audit.actorUserId,
    action,
    targetType: target.type,
    targetId: target.id,
    ipAddress: audit.ipAddress ?? null,
    userAgent: audit.userAgent ?? null,
    metadata,
  });

async function answered(tx: ScopedRepository, invoiceId: string, complete: Complete) {
  const [invoice] = await tx.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, invoiceId)).limit(1);
  const body = { workspace: await workspaceNow(tx), invoice: invoice! };
  await complete(tx, body);
  return body;
}

/** Money that came another way: the same code as the provider's webhook, for the invoice's own amount. */
export async function recordPayment(
  repo: ScopedRepository,
  providers: PaymentProviders,
  invoiceId: string,
  input: RecordPaymentInput,
  audit: AdminAudit,
  complete: Complete,
) {
  const body = await repo.transaction(async (tx) => {
    const { unpaid, amountCents, currency } = await lockInvoice(tx, invoiceId);
    if (!unpaid) throw notPayable();
    const { method, reference = null, paidAt, attemptId } = input;
    // Only a page of this invoice that the provider calls paid and whose money is not yet accounted for. Without
    // this a transfer could be recorded against an open page, and a card payment on it would pass as the same money.
    let attempt: { id: string; paymentId: null } | undefined;
    if (attemptId) {
      const [named] = await tx.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, attemptId)).limit(1);
      if (!named || named.invoiceId !== invoiceId || !named.providerPaidSeenAt || named.outcome) {
        throw new ApiHttpError(409, "ATTEMPT_NOT_RECORDABLE", "The provider hasn't reported this payment as paid, or it is already settled.");
      }
      attempt = { id: named.id, paymentId: null };
    }
    await confirmPayment(tx, {
      ...(attempt ? { attempt } : {}),
      eventId: `manual:${randomUUID()}`,
      invoiceId,
      amountCents,
      currency,
      recorded: { method, reference, paidAt: paidAt ? new Date(paidAt) : new Date(), audit },
    });
    return answered(tx, invoiceId, complete);
  });
  // A page still open for it must take no more; the daily check tries again if this fails.
  await closeLivePage(repo, providers, invoiceId).catch(() => undefined);
  return body;
}

/**
 * An invoice that should not have been sent. It lifts no lock: whether the
 * workspace may write again is the admin's own decision, through its status.
 */
export async function voidInvoice(
  repo: ScopedRepository,
  providers: PaymentProviders,
  invoiceId: string,
  { reason }: VoidInvoiceInput,
  audit: AdminAudit,
  complete: Complete,
) {
  // Its payment page is closed before the invoice is voided, with no lock held.
  const closed = await closeLivePage(repo, providers, invoiceId);
  if (closed === "paid") throw paymentInProgress();
  if (closed === "unanswered") throw providerUnavailable();
  return repo.transaction(async (tx) => {
    const { unpaid, status, amountCents, currency } = await lockInvoice(tx, invoiceId);
    if (!unpaid) throw new ApiHttpError(409, "INVOICE_NOT_VOIDABLE", "A paid or void invoice cannot be voided.");
    await tx
      .update(workspaceInvoices)
      .set({ status: "void", voidedAt: new Date(), voidReason: reason })
      .where(eq(workspaceInvoices.id, invoiceId));
    await audited(tx, audit, "billing.invoice_voided", { type: "invoice", id: invoiceId }, { reason, previousStatus: status, nextStatus: "void", amountCents, currency });
    await appendEvent(tx, { type: "billing.invoice_voided", aggregate: { id: invoiceId, seq: 0 }, actor: BILLING, payload: { invoiceId } });
    return answered(tx, invoiceId, complete);
  });
}

/** Moves the day an unpaid plan invoice locks the workspace. A workspace locked already stays so. */
export const extendGrace = (repo: ScopedRepository, invoiceId: string, input: ExtendGraceInput, audit: AdminAudit, complete: Complete) =>
  repo.transaction(async (tx) => {
    const { unpaid, kind, locksAt } = await lockInvoice(tx, invoiceId);
    // Only a plan invoice locks anyone, so for no other is there a day to move.
    if (!unpaid || kind !== "plan") throw notPayable();
    const until = new Date(input.until);
    if (until <= locksAt || until <= new Date()) {
      throw new ApiHttpError(400, "GRACE_NOT_LATER", `Choose a date that is still to come and later than ${locksAt.toISOString()}, when the grace period ends now.`);
    }
    await tx.update(workspaceInvoices).set({ graceUntil: until }).where(eq(workspaceInvoices.id, invoiceId));
    const dates = { from: locksAt.toISOString(), until: until.toISOString() };
    await audited(tx, audit, "billing.grace_extended", { type: "invoice", id: invoiceId }, dates);
    await appendEvent(tx, {
      type: "billing.grace_extended",
      aggregate: { id: invoiceId, seq: 0 },
      actor: BILLING,
      payload: { invoiceId, until: dates.until },
    });
    return answered(tx, invoiceId, complete);
  });

export const recordSetupFee = (repo: ScopedRepository, input: RecordSetupFeeInput, audit: AdminAudit, complete: Complete) =>
  repo.transaction(async (tx) => {
    // The money of an open setup invoice is recorded on it, not beside it.
    await lockWorkspace(tx);
    await refuseWhileSetupInvoiced(tx);
    const { setupFeeStatus: from } = await workspaceNow(tx);
    const workspace = await versioned("workspace", (row: typeof workspaces.$inferSelect) => row, workspaceGone, () =>
      tx.updateVersioned(workspaces, {
        id: tx.workspaceId,
        expectedRowVersion: input.expectedRowVersion,
        set: { setupFeeStatus: input.status, updatedAt: new Date() },
      }),
    );
    await audited(tx, audit, "workspace.setup_fee_recorded", { type: "workspace", id: tx.workspaceId }, {
      from,
      to: input.status,
      reference: input.reference ?? null,
    });
    const body = { workspace: toWorkspaceWire(workspace) };
    await complete(tx, body);
    return body;
  });
