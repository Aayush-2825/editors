/**
 * What a signed provider message does (BILLING-AUTOMATION-PLAN §6). States only
 * move forward, so a message seen twice, late or out of order changes nothing:
 * no event time orders anything. One transaction: the workspace row, the claim,
 * then invoice, attempt, receipt and counter.
 */
import type { OnlineProvider, PaymentProviders, ProviderMessage, ReadWebhook } from "@repo/billing";
import { closeLivePage } from "@repo/commands";
import {
  auditLogs,
  billingPaymentAttempts,
  billingWebhookEvents,
  createRepository,
  eq,
  generateId,
  workspaceInvoices,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { findPaymentAttempt } from "@repo/db/lookups";
import { BILLING, confirmPayment, lockWorkspace } from "./billing.js";

export interface MessageResult {
  readonly ok: true;
  readonly deduplicated?: boolean;
  readonly applied?: boolean;
}

type Attempt = typeof billingPaymentAttempts.$inferSelect;
type Paid = Extract<ProviderMessage, { type: "paid" }>;

const audit = (tx: ScopedRepository, action: string, invoiceId: string, metadata: Record<string, unknown>) =>
  tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: null,
    action,
    targetType: "invoice",
    targetId: invoiceId,
    metadata: { ...metadata, actor: BILLING },
  });

/** Money for a page that has had money already. */
async function paidAgain(tx: ScopedRepository, eventId: string, attempt: Attempt, message: Paid): Promise<string> {
  const [invoice] = await tx.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, attempt.invoiceId)).limit(1);
  const set = (values: Partial<typeof billingPaymentAttempts.$inferInsert>) =>
    tx.update(billingPaymentAttempts).set(values).where(eq(billingPaymentAttempts.id, attempt.id));
  const listed = { resolvedAt: null, resolvedById: null, resolutionNote: null };

  // The same payment under another event, told by what is signed.
  if (attempt.externalPaymentId && attempt.externalPaymentId === message.paymentId) return "repeat";
  // A platform admin recorded this page's money before the message came.
  if (attempt.outcome === "recorded" && !attempt.externalPaymentId) {
    const same = invoice!.amountCents === message.amountCents && invoice!.currency === message.currency;
    await set({ externalPaymentId: message.paymentId, ...(same ? {} : { outcome: "mismatch", ...listed }) });
    if (same) return "repeat";
    await audit(tx, "billing.payment_mismatch", attempt.invoiceId, {
      eventId,
      expected: { amountCents: invoice!.amountCents, currency: invoice!.currency },
      received: { amountCents: message.amountCents, currency: message.currency },
    });
    return "mismatch";
  }
  if (!attempt.externalPaymentId || !message.paymentId) return "repeat";
  // A second, different payment on one page: somebody has to give it back. A page whose money did not
  // match stays listed as that, or the console would show only the lesser of its two troubles.
  await set({ outcome: attempt.outcome === "mismatch" ? "mismatch" : "duplicate", ...listed });
  await audit(tx, "billing.payment_duplicate", attempt.invoiceId, {
    eventId,
    amountCents: message.amountCents,
    currency: message.currency,
  });
  return "duplicate";
}

async function apply(tx: ScopedRepository, eventId: string, attempt: Attempt, message: Exclude<ProviderMessage, { type: "ignored" }>): Promise<string> {
  const set = (values: Partial<typeof billingPaymentAttempts.$inferInsert>) =>
    tx.update(billingPaymentAttempts).set(values).where(eq(billingPaymentAttempts.id, attempt.id));
  const live = attempt.status === "creating" || attempt.status === "open";

  switch (message.type) {
    case "paid": {
      if (attempt.status === "succeeded") return paidAgain(tx, eventId, attempt, message);
      const result = await confirmPayment(tx, {
        eventId,
        invoiceId: attempt.invoiceId,
        amountCents: message.amountCents,
        currency: message.currency,
        attempt: { id: attempt.id, paymentId: message.paymentId },
      });
      // "Paid" can come before the page's own id was stored. Written after the invoice: rows are
      // taken in the order of MASTER-EXECUTION-PLAN §5.
      if (!attempt.externalId && message.externalId) await set({ externalId: message.externalId });
      return result.outcome;
    }
    case "expired":
      // Nothing leaves `succeeded`.
      if (!live) return "ignored";
      await set({ status: "expired" });
      return "expired";
    case "failed":
      // A refused card is not an unpaid invoice: only its date makes an invoice overdue.
      if (attempt.status === "succeeded") return "ignored";
      await set({ failureCode: message.code.slice(0, 80) });
      return "failed";
    case "reversed":
      // Refunds and disputes are settled by a person; nothing changes by itself.
      await audit(tx, "billing.payment_reversed", attempt.invoiceId, { eventId, what: message.what, amountCents: message.amountCents });
      return "reversed";
  }
}

export async function applyProviderMessage(
  db: Database,
  providers: PaymentProviders,
  provider: OnlineProvider,
  webhook: ReadWebhook,
  log: (line: string) => void,
): Promise<MessageResult> {
  const { message, eventId, eventType } = webhook;
  if (message.type === "ignored") return { ok: true };
  const found = await findPaymentAttempt(db, provider, {
    externalId: "externalId" in message ? message.externalId : null,
    reference: message.reference,
    paymentId: "paymentId" in message ? message.paymentId : null,
  });
  // A provider account sends everything it has: what is not ours is answered 200, or it would be sent for days.
  if (!found) {
    log(`[billing] ${provider} ${eventType} is about no payment of ours`);
    return { ok: true };
  }

  const repo = createRepository(db).systemScope(found.workspaceId, "billing webhook");
  const outcome = await repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    // Only ids, amounts and the type are kept: a message can carry the payer's email and phone.
    const [claim] = await tx
      .insert(billingWebhookEvents)
      .values({
        id: generateId(),
        provider,
        eventId,
        eventType: eventType.slice(0, 160),
        attemptId: found.id,
        payload: {
          ...("externalId" in message ? { externalId: message.externalId } : {}),
          ...("paymentId" in message ? { paymentId: message.paymentId } : {}),
          ...("amountCents" in message ? { amountCents: message.amountCents } : {}),
          ...("currency" in message ? { currency: message.currency } : {}),
        },
      })
      .onConflictDoNothing({ target: [billingWebhookEvents.provider, billingWebhookEvents.eventId] })
      .returning({ id: billingWebhookEvents.id });
    if (!claim) return null;
    const [attempt] = await tx.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, found.id)).limit(1);
    const result = await apply(tx, eventId, attempt!, message);
    await tx.update(billingWebhookEvents).set({ outcome: result }).where(eq(billingWebhookEvents.id, claim.id));
    return result;
  });

  if (outcome === null) return { ok: true, deduplicated: true };
  // Paid through one page: any other still open must take no more.
  if (outcome === "paid") await closeLivePage(repo, providers, found.invoiceId).catch(() => undefined);
  return { ok: true, deduplicated: false, applied: ["paid", "expired", "failed", "reversed"].includes(outcome) };
}
