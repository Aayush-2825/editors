import { describe, expect, it } from "vitest";
import { addMonths, daysInPeriod, duePeriodStart, firstPeriodStart, invoiceTotals, periodEnd, usageCharge, type DraftLine, type UsageDay } from "./billing.js";

const at = (day: string) => new Date(`${day}T12:00:00.000Z`);
const GB = 1_000_000_000;

describe("periods", () => {
  it.each([
    [1, "2026-03-01", "2026-03-01"],
    [1, "2026-03-02", "2026-04-01"],
    [15, "2026-12-20", "2027-01-15"],
    [28, "2027-02-10", "2027-02-28"],
  ])("day %i asked on %s starts on %s, never in the past", (day, now, start) => {
    expect(firstPeriodStart(day, at(now))).toBe(start);
  });

  it.each([
    ["2027-01-28", "2027-02-27", 31],
    ["2027-02-01", "2027-02-28", 28],
    ["2028-02-01", "2028-02-29", 29],
    ["2026-12-15", "2027-01-14", 31],
    ["2026-04-01", "2026-04-30", 30],
  ])("the period from %s ends on %s and has %i days", (start, end, days) => {
    expect(periodEnd(start)).toBe(end);
    expect(daysInPeriod(start)).toBe(days);
  });

  it("gives the current period only, never the missed ones", () => {
    expect(duePeriodStart("2027-03-01", at("2027-02-28"))).toBeNull();
    expect(duePeriodStart("2027-03-01", at("2027-03-01"))).toBe("2027-03-01");
    expect(duePeriodStart("2027-03-01", at("2027-05-09"))).toBe("2027-05-01");
  });

  it("never lets two periods share a day, over two years of them", () => {
    let start = "2026-01-28";
    for (let month = 0; month < 24; month++) {
      const next = addMonths(start, 1);
      expect(new Date(`${next}T00:00:00Z`).getTime() - new Date(`${periodEnd(start)}T00:00:00Z`).getTime()).toBe(86_400_000);
      start = next;
    }
  });
});

describe("usage above the allowance", () => {
  const day = (billedBytes: number, over: Partial<UsageDay> = {}): UsageDay => ({ billedBytes, quotaBytes: 100 * GB, overageEnabled: true, ...over });
  const charge = (days: UsageDay[], pricePerGbCents = 300, length = 30) => usageCharge({ days, daysInPeriod: length, pricePerGbCents });

  it.each([
    ["no day over", [day(100 * GB), day(1)], 0],
    ["one day over by 10 GB", [day(110 * GB)], 100],
    ["every day over by 10 GB", Array.from({ length: 30 }, () => day(110 * GB)), 3000],
    ["overage off that day", [day(110 * GB, { overageEnabled: false })], 0],
    ["a day without the allowance kept", [day(110 * GB, { quotaBytes: null })], 0],
    ["an allowance raised mid-month", [day(110 * GB), day(110 * GB, { quotaBytes: 200 * GB })], 100],
  ])("%s", (_name, days, amountCents) => {
    expect(charge(days).amountCents).toBe(amountCents);
  });

  it("counts a missing day as nothing and says how many were measured", () => {
    expect(charge([day(110 * GB), day(110 * GB)])).toMatchObject({ amountCents: 200, daysMeasured: 2 });
  });

  it("rounds once, at the end, half up", () => {
    // 0.5 GB-days at 30 cents over 30 days is 0.5 cents.
    expect(charge([day(100 * GB + GB / 2)], 30).amountCents).toBe(1);
    expect(charge([day(100 * GB + GB / 2 - 1)], 30).amountCents).toBe(0);
    // Two halves make one, not two.
    expect(charge([day(100 * GB + GB / 4), day(100 * GB + GB / 4)], 30).amountCents).toBe(1);
  });

  it("refuses an amount that does not fit an invoice", () => {
    expect(() => charge([day(Number.MAX_SAFE_INTEGER)], 100_000)).toThrow(RangeError);
  });
});

describe("totals", () => {
  const line = (amountCents: number): DraftLine => ({ kind: "plan", description: "Plan", quantity: 1, amountCents, detail: {} });

  it("is the sum of its lines, tax included", () => {
    for (const [charges, rate] of [[[line(9900)], 0], [[line(9900), line(101)], 1800], [[line(1)], 5000]] as const) {
      const total = invoiceTotals(charges, rate);
      expect(total.lines.reduce((sum, row) => sum + row.amountCents, 0)).toBe(total.amountCents);
    }
    expect(invoiceTotals([line(9900), line(101)], 1800)).toMatchObject({ taxCents: 1800, amountCents: 11_801 });
    expect(invoiceTotals([line(9900)], 0).lines).toHaveLength(1);
  });
});
