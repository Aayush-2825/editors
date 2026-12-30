/**
 * The platform admin's side of automatic billing (BILLING-AUTOMATION-PLAN §4.4,
 * §7): the switch and its preview, the setup fee invoice, and closing a payment
 * problem. Each takes the workspace row first and is audited. None marks a
 * provider's payment as made.
 */
import type { PaymentProviders } from "@repo/billing";
import { appendEvent, closeLivePage, draftMonthlyInvoice, insertInvoice, isBillingCurrency, numberInvoice, taxRateOf } from "@repo/commands";
import {
  and,
  auditLogs,
  billingPaymentAttempts,
  eq,
  generateId,
  inArray,
  workspaceBillingProfiles,
  workspaceInvoices,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { firstPeriodStart } from "@repo/domain";
import type { BillingAutomationInput } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { BILLING, invoiceRow, lockWorkspace } from "./billing.js";
import { providerUnavailable } from "./checkout.js";
import type { AuditSource } from "./support.js";

interface AdminAudit extends AuditSource {
  readonly actorUserId: string;
}

const audited = (tx: ScopedRepository, audit: AdminAudit, action: string, target: { type: string; id: string }, metadata: Record<string, unknown>) =>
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

const profileOf = async (repo: ScopedRepository) => (await repo.select().from(workspaceBillingProfiles).limit(1))[0];

/** The invoice the monthly job would write next. Nothing is written, and nothing is locked. */
export async function previewInvoice(repo: ScopedRepository, periodDay: number | undefined, now = new Date()) {
  const profile = await profileOf(repo);
  const day = profile?.periodDay ?? periodDay;
  if (!day) throw new ApiHttpError(400, "PERIOD_DAY_REQUIRED", "Choose the day of the month the period starts on.");
  const start = profile?.automatic && profile.nextPeriodStart ? profile.nextPeriodStart : firstPeriodStart(day, now);
  const draft = await draftMonthlyInvoice(repo, start, profile?.taxRateBp ?? 0);
  return { periodDay: day, periodStart: start, invoice: draft };
}

export async function setAutomation(repo: ScopedRepository, input: BillingAutomationInput, audit: AdminAudit, now = new Date()) {
  return repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const current = await profileOf(tx);
    // No row yet reads as version 0.
    if ((current?.rowVersion ?? 0) !== input.expectedRowVersion) {
      throw new ApiHttpError(409, "STALE_RESOURCE", "These details changed meanwhile. Reload and try again.");
    }
    if (input.periodDay !== undefined && current?.periodDay && input.periodDay !== current.periodDay) {
      throw new ApiHttpError(409, "PERIOD_DAY_FIXED", "The billing day can't be changed once it is set.");
    }
    const periodDay = current?.periodDay ?? input.periodDay ?? null;
    if (input.automatic && !periodDay) throw new ApiHttpError(400, "PERIOD_DAY_REQUIRED", "Choose the day of the month the period starts on.");
    // Switching on starts with the next such day; while it stays on, the date stays where the job left it.
    const nextPeriodStart = !input.automatic
      ? (current?.nextPeriodStart ?? null)
      : current?.automatic
        ? current.nextPeriodStart
        : firstPeriodStart(periodDay!, now);
    const set = {
      automatic: input.automatic,
      periodDay,
      nextPeriodStart,
      taxRateBp: input.taxRateBp ?? current?.taxRateBp ?? 0,
    };
    const [saved] = current
      ? await tx
          .update(workspaceBillingProfiles)
          .set({ ...set, rowVersion: current.rowVersion + 1, updatedAt: now })
          .where(eq(workspaceBillingProfiles.id, current.id))
          .returning()
      : await tx.insert(workspaceBillingProfiles).values({ id: generateId(), ...set }).returning();
    const words = ({ automatic, periodDay, taxRateBp }: typeof set) => ({ automatic, periodDay, taxRateBp });
    await audited(tx, audit, "billing.automation_changed", { type: "billing_profile", id: saved!.id }, {
      before: words(current ?? { automatic: false, periodDay: null, nextPeriodStart: null, taxRateBp: 0 }),
      after: words(set),
    });
    return { profile: saved! };
  });
}

/** The setup fee as an invoice, once: a second is refused while one stands. It locks nobody (Q6). */
export async function issueSetupInvoice(repo: ScopedRepository, audit: AdminAudit, complete: Complete) {
  return repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const [workspace] = await tx
      .select({ planConfig: workspaces.planConfig, setupFeeStatus: workspaces.setupFeeStatus })
      .from(workspaces)
      .where(eq(workspaces.id, tx.workspaceId))
      .limit(1);
    if (workspace!.setupFeeStatus !== "pending") throw new ApiHttpError(409, "SETUP_FEE_SETTLED", "The setup fee is already paid or waived.");
    await refuseWhileSetupInvoiced(tx, ["open", "overdue", "paid"]);
    const { setupFeeCents, currency = "USD" } = workspace!.planConfig;
    if (!setupFeeCents) throw new ApiHttpError(409, "SETUP_FEE_PRICE_NOT_SET", "Set the setup fee's amount first.");
    if (!isBillingCurrency(currency)) throw new ApiHttpError(422, "PROVIDER_NOT_AVAILABLE", "This payment method isn't available for your currency.");
    const invoice = await insertInvoice(tx, {
      kind: "setup",
      currency,
      charges: [{ kind: "setup", description: "Setup fee", quantity: 1, amountCents: setupFeeCents, detail: {} }],
      taxRateBp: await taxRateOf(tx),
    });
    await audited(tx, audit, "billing.invoice_issued", { type: "invoice", id: invoice.id }, {
      kind: "setup",
      amountCents: invoice.amountCents,
      currency,
    });
    await appendEvent(tx, { type: "billing.invoice_issued", aggregate: { id: invoice.id, seq: 0 }, actor: BILLING, payload: { invoiceId: invoice.id } });
    await numberInvoice(tx, invoice.id);
    const body = { invoice: await invoiceRow(tx, invoice.id) };
    await complete(tx, body);
    return body;
  });
}

/** The caller's transaction holds the workspace row. */
export async function refuseWhileSetupInvoiced(tx: ScopedRepository, statuses: readonly ("open" | "overdue" | "paid")[] = ["open", "overdue"]) {
  const [standing] = await tx
    .select({ id: workspaceInvoices.id })
    .from(workspaceInvoices)
    .where(and(eq(workspaceInvoices.kind, "setup"), inArray(workspaceInvoices.status, [...statuses])))
    .limit(1);
  if (standing) {
    throw new ApiHttpError(409, "SETUP_FEE_INVOICED", "The setup fee has an open invoice. Record the payment there, or void it first.");
  }
}

/**
 * Closes a payment problem with a note: paid twice, another amount, or seen paid
 * at the provider with no message. It changes no invoice.
 */
export async function resolveAttempt(
  repo: ScopedRepository,
  providers: PaymentProviders,
  attemptId: string,
  note: string,
  audit: AdminAudit,
  now = new Date(),
) {
  const find = async (tx: ScopedRepository) => {
    const [attempt] = await tx.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, attemptId)).limit(1);
    if (!attempt) throw new ApiHttpError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found.");
    const unconfirmed = attempt.providerPaidSeenAt && !attempt.outcome;
    if (attempt.resolvedAt || !(unconfirmed || attempt.outcome === "duplicate" || attempt.outcome === "mismatch")) {
      throw new ApiHttpError(409, "ATTEMPT_NOT_RESOLVABLE", "This payment needs no attention.");
    }
    return attempt;
  };
  const before = await find(repo);
  // A page that may still take money is closed first, with no lock held.
  if (before.status === "creating" || before.status === "open") {
    if ((await closeLivePage(repo, providers, before.invoiceId, now)) === "unanswered") throw providerUnavailable();
  }
  return repo.transaction(async (tx) => {
    await lockWorkspace(tx);
    const attempt = await find(tx);
    const [saved] = await tx
      .update(billingPaymentAttempts)
      .set({
        resolvedAt: now,
        resolvedById: audit.actorUserId,
        resolutionNote: note,
        ...(attempt.status === "creating" || attempt.status === "open" ? { status: "abandoned" as const } : {}),
      })
      .where(eq(billingPaymentAttempts.id, attempt.id))
      .returning();
    await audited(tx, audit, "billing.attempt_resolved", { type: "invoice", id: attempt.invoiceId }, { attemptId, note });
    return { attempt: saved! };
  });
}
