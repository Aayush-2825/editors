/**
 * Writing invoices (BILLING-AUTOMATION-PLAN §2): every invoice is written here,
 * with its lines, and numbered last. The API (a purchase, the console, Pay) and
 * the worker (the monthly job) both call it. No amount here comes from a caller
 * outside the server.
 *
 * Lock order (§10.1): workspaces → workspace_billing_profiles →
 * workspace_invoices → billing_payment_attempts → billing_receipts →
 * billing_document_counters.
 */
import {
  and,
  auditLogs,
  eq,
  generateId,
  gte,
  lt,
  storageUsageSnapshots,
  workspaceBillingProfiles,
  workspaceInvoiceLines,
  workspaceInvoices,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { addMonths, daysInPeriod, duePeriodStart, invoiceTotals, periodEnd, usageCharge, type DraftLine } from "@repo/domain";
import { BILLING_CURRENCIES, type BillingCurrency, type BillingProviderName, type InvoiceKind } from "@repo/shared";
import { appendEvent } from "./events.js";

const DAY_MS = 86_400_000;
/** An invoice is due this many days after it is written, unless the console says otherwise. */
export const INVOICE_DUE_DAYS = 7;
export const BILLING_JOB = { kind: "system", id: "billing-job" } as const;

export interface NewInvoiceRow {
  readonly kind: InvoiceKind;
  readonly currency: string;
  readonly charges: readonly DraftLine[];
  readonly taxRateBp: number;
  readonly dueAt?: Date;
  readonly provider?: BillingProviderName;
  readonly storageGb?: number;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

/**
 * The invoice and its lines, in the caller's transaction, which holds the
 * workspace row. It has no number yet: `numberInvoice` is the last statement of
 * the transaction, so the counter stays the last lock.
 */
export async function insertInvoice(tx: ScopedRepository, input: NewInvoiceRow) {
  const { lines, taxCents, amountCents } = invoiceTotals(input.charges, input.taxRateBp);
  const [invoice] = await tx
    .insert(workspaceInvoices)
    .values({
      id: generateId(),
      kind: input.kind,
      provider: input.provider ?? "manual",
      amountCents,
      taxCents,
      currency: input.currency,
      status: "open",
      storageGb: input.storageGb ?? null,
      periodStart: input.periodStart ?? null,
      periodEnd: input.periodEnd ?? null,
      dueAt: input.dueAt ?? new Date(Date.now() + INVOICE_DUE_DAYS * DAY_MS),
    })
    .returning();
  await tx.insert(workspaceInvoiceLines).values(lines.map((line, position) => ({ id: generateId(), invoiceId: invoice!.id, position, ...line })));
  return invoice!;
}

export async function numberInvoice(tx: ScopedRepository, invoiceId: string): Promise<string> {
  const number = await tx.nextDocumentNumber("INV");
  await tx.update(workspaceInvoices).set({ number }).where(eq(workspaceInvoices.id, invoiceId));
  return number;
}

/** A workspace's tax rate; 0 until a platform admin sets one. */
export async function taxRateOf(repo: ScopedRepository): Promise<number> {
  const [profile] = await repo.select({ taxRateBp: workspaceBillingProfiles.taxRateBp }).from(workspaceBillingProfiles).limit(1);
  return profile?.taxRateBp ?? 0;
}

export const isBillingCurrency = (currency: string): currency is BillingCurrency =>
  (BILLING_CURRENCIES as readonly string[]).includes(currency);

/**
 * The monthly invoice for the period from `start`, not written: the plan in
 * advance, and what the month before held above the allowance. `null` while the
 * plan has no price.
 */
export async function draftMonthlyInvoice(repo: ScopedRepository, start: string, taxRateBp: number) {
  const [workspace] = await repo.select({ planConfig: workspaces.planConfig }).from(workspaces).limit(1);
  const plan = workspace?.planConfig;
  if (!plan?.priceCents) return null;
  const currency = plan.currency ?? "USD";
  if (!isBillingCurrency(currency)) throw new Error(`workspace ${repo.workspaceId}: no invoice can be written in ${currency}`);
  const end = periodEnd(start);
  const charges: DraftLine[] = [
    { kind: "plan", description: `${plan.tierName} plan, ${start} to ${end}`, quantity: 1, amountCents: plan.priceCents, detail: { tierName: plan.tierName } },
  ];

  if (plan.overagePricePerGbCents) {
    const past = addMonths(start, -1);
    const days = await repo
      .select({ billedBytes: storageUsageSnapshots.billedBytes, quotaBytes: storageUsageSnapshots.quotaBytes, overageEnabled: storageUsageSnapshots.overageEnabled })
      .from(storageUsageSnapshots)
      .where(and(gte(storageUsageSnapshots.snapshotDate, past), lt(storageUsageSnapshots.snapshotDate, start)));
    const usage = usageCharge({ days, daysInPeriod: daysInPeriod(past), pricePerGbCents: plan.overagePricePerGbCents });
    if (usage.amountCents > 0) {
      charges.push({
        kind: "overage",
        description: `Storage above the allowance, ${past} to ${periodEnd(past)} (${usage.daysMeasured} days measured)`,
        quantity: 1,
        amountCents: usage.amountCents,
        detail: { daysMeasured: usage.daysMeasured, averageOverBytes: usage.averageOverBytes, pricePerGbCents: plan.overagePricePerGbCents },
      });
    }
  }
  return { currency, periodStart: start, periodEnd: end, charges, ...invoiceTotals(charges, taxRateBp) };
}

const LOCKED = ["read_only", "suspended"];

export type MonthlyOutcome = "written" | "not_due" | "locked" | "no_price" | "exists";

/**
 * The workspace's invoice for the period that has begun, once. Nothing is
 * written without automation, for a locked workspace, or without a price.
 */
export async function issueMonthlyInvoice(repo: ScopedRepository, now: Date = new Date()): Promise<{ outcome: MonthlyOutcome; invoiceId?: string }> {
  // A look without a lock, so the hourly job does not lock every workspace.
  const [candidate] = await repo.select().from(workspaceBillingProfiles).limit(1);
  if (!candidate?.automatic || !candidate.nextPeriodStart || !duePeriodStart(candidate.nextPeriodStart, now)) return { outcome: "not_due" };

  return repo.transaction(async (tx) => {
    const [workspace] = await tx.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, tx.workspaceId)).limit(1).for("no key update");
    // Debt does not grow behind a lock. The date stays, and the current period is written once it opens.
    if (!workspace || LOCKED.includes(workspace.status)) return { outcome: "locked" };
    const [profile] = await tx.select().from(workspaceBillingProfiles).limit(1).for("no key update");
    const start = profile?.automatic && profile.nextPeriodStart ? duePeriodStart(profile.nextPeriodStart, now) : null;
    if (!profile || !start) return { outcome: "not_due" };

    const moveOn = () =>
      tx
        .update(workspaceBillingProfiles)
        .set({ nextPeriodStart: addMonths(start, 1), updatedAt: now })
        .where(eq(workspaceBillingProfiles.id, profile.id));
    const [existing] = await tx
      .select({ id: workspaceInvoices.id })
      .from(workspaceInvoices)
      .where(and(eq(workspaceInvoices.kind, "plan"), eq(workspaceInvoices.periodStart, start)))
      .limit(1);
    if (existing) {
      // Voided ones included: a corrected month is an invoice by hand.
      await moveOn();
      return { outcome: "exists", invoiceId: existing.id };
    }
    const draft = await draftMonthlyInvoice(tx, start, profile.taxRateBp);
    if (!draft) return { outcome: "no_price" };

    const invoice = await insertInvoice(tx, {
      kind: "plan",
      currency: draft.currency,
      charges: draft.charges,
      taxRateBp: profile.taxRateBp,
      periodStart: draft.periodStart,
      periodEnd: draft.periodEnd,
      dueAt: new Date(now.getTime() + INVOICE_DUE_DAYS * DAY_MS),
    });
    await moveOn();
    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: null,
      action: "billing.invoice_issued",
      targetType: "invoice",
      targetId: invoice.id,
      metadata: {
        kind: "plan",
        periodStart: draft.periodStart,
        periodEnd: draft.periodEnd,
        amountCents: invoice.amountCents,
        currency: invoice.currency,
        lines: draft.lines.map((line) => ({ kind: line.kind, amountCents: line.amountCents, ...line.detail })),
        actor: BILLING_JOB,
      },
    });
    await appendEvent(tx, { type: "billing.invoice_issued", aggregate: { id: invoice.id, seq: 0 }, actor: BILLING_JOB, payload: { invoiceId: invoice.id } });
    await numberInvoice(tx, invoice.id);
    return { outcome: "written", invoiceId: invoice.id };
  });
}
