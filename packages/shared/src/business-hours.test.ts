import { describe, expect, it } from "vitest";
import { businessHoursBetween } from "./phase4.js";

const QUARTER = 15 * 60_000;
const DAY = 86_400_000;

/** The same hours, found by asking of every quarter hour whether the office was open. */
function sampled(start: number, end: number, timeZone: string) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", hourCycle: "h23" });
  let open = 0;
  for (let at = Math.max(start, end - 30 * DAY); at < end; at += QUARTER) {
    const parts = new Map(format.formatToParts(at + QUARTER / 2).map((part) => [part.type, part.value]));
    const hour = Number(parts.get("hour"));
    if (!["Sat", "Sun"].includes(parts.get("weekday")!) && hour >= 9 && hour < 18) open += 1;
  }
  return open / 4;
}

describe("businessHoursBetween", () => {
  // Zones with a clock change, a half hour and three quarters of an hour; spans across both changes of 2026.
  const zones = ["UTC", "Europe/London", "America/New_York", "Asia/Kolkata", "Asia/Kathmandu"];
  it.each(zones)("agrees with quarter-hour sampling in %s", (zone) => {
    let seed = 7;
    const next = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    for (const from of ["2026-03-01", "2026-10-01"]) {
      for (let i = 0; i < 20; i += 1) {
        const start = Date.parse(`${from}T00:00:00Z`) + next(40 * 96) * QUARTER;
        const end = start + next(45 * 96) * QUARTER;
        expect(businessHoursBetween(new Date(start), new Date(end), { timeZone: zone }), `${start} ${end}`).toBe(sampled(start, end, zone));
      }
    }
  });
});
