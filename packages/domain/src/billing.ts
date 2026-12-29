/**
 * The arithmetic of billing (BILLING-AUTOMATION-PLAN §2): periods and amounts.
 * Pure. Dates are UTC days written `YYYY-MM-DD`, as the storage snapshots are.
 * Money is whole cents (or paise); byte arithmetic is in `bigint` and rounded
 * once, at the end, half up.
 */
const BYTES_PER_GB = 1_000_000_000n;
/** `amount_cents` is a 32 bit column. */
const MAX_AMOUNT_CENTS = 2_147_483_647;

const day = (date: Date) => date.toISOString().slice(0, 10);
const utc = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** The same day of the month `months` later. Period days are 1 to 28, so every month has it. */
export function addMonths(date: string, months: number): string {
  const from = utc(date);
  return day(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, from.getUTCDate())));
}

/** The next `periodDay` of a month that is not in the past: where automation starts. */
export function firstPeriodStart(periodDay: number, now: Date): string {
  const today = day(now);
  const thisMonth = day(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), periodDay)));
  return thisMonth >= today ? thisMonth : addMonths(thisMonth, 1);
}

/** A period runs from its day to the day before it in the next month. */
export function periodEnd(start: string): string {
  return day(new Date(utc(addMonths(start, 1)).getTime() - 86_400_000));
}

/**
 * The period to invoice today, given the next one not yet dealt with: the latest
 * that has begun. Periods missed behind a lock or an outage are not written.
 */
export function duePeriodStart(next: string, now: Date): string | null {
  const today = day(now);
  if (next > today) return null;
  let start = next;
  while (addMonths(start, 1) <= today) start = addMonths(start, 1);
  return start;
}

export function daysInPeriod(start: string): number {
  return (utc(addMonths(start, 1)).getTime() - utc(start).getTime()) / 86_400_000;
}

/** `a / b` rounded half up; both not negative. */
const roundedDivision = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);

function cents(value: bigint): number {
  if (value < 0n || value > BigInt(MAX_AMOUNT_CENTS)) throw new RangeError("The amount does not fit an invoice.");
  return Number(value);
}

export interface UsageDay {
  readonly billedBytes: number;
  /** `null` on a day measured before the allowance was kept: never billed. */
  readonly quotaBytes: number | null;
  readonly overageEnabled: boolean | null;
}

/**
 * What was held above the allowance in one period, at a monthly price per GB of
 * 1,000,000,000 bytes. A day without a snapshot counts as nothing.
 */
export function usageCharge(input: { readonly days: readonly UsageDay[]; readonly daysInPeriod: number; readonly pricePerGbCents: number }) {
  let overByteDays = 0n;
  let daysMeasured = 0;
  for (const measured of input.days) {
    if (measured.quotaBytes === null) continue;
    daysMeasured += 1;
    if (!measured.overageEnabled) continue;
    const over = BigInt(measured.billedBytes) - BigInt(measured.quotaBytes);
    if (over > 0n) overByteDays += over;
  }
  const amountCents = cents(roundedDivision(overByteDays * BigInt(input.pricePerGbCents), BigInt(input.daysInPeriod) * BYTES_PER_GB));
  return { amountCents, daysMeasured, averageOverBytes: Number(overByteDays / BigInt(input.daysInPeriod)) };
}

export interface DraftLine {
  readonly kind: "plan" | "overage" | "storage" | "setup" | "manual" | "tax";
  readonly description: string;
  readonly quantity: number;
  readonly amountCents: number;
  readonly detail: Record<string, unknown>;
}

/**
 * An invoice's lines and total: the charges, and a tax line when the workspace
 * has a rate. The total is always the sum of the lines.
 */
export function invoiceTotals(charges: readonly DraftLine[], taxRateBp: number) {
  const subtotal = charges.reduce((sum, line) => sum + BigInt(line.amountCents), 0n);
  const taxCents = cents(roundedDivision(subtotal * BigInt(taxRateBp), 10_000n));
  const lines: readonly DraftLine[] =
    taxCents > 0
      ? [...charges, { kind: "tax", description: `Tax (${taxRateBp / 100}%)`, quantity: 1, amountCents: taxCents, detail: { rateBp: taxRateBp } }]
      : charges;
  return { lines, taxCents, amountCents: cents(subtotal + BigInt(taxCents)) };
}
