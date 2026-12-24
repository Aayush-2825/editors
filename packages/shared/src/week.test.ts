import { describe, expect, it } from "vitest";
import { lastDays, startOfNextWeek, startOfWeek } from "./timing.js";

const week = (now: string, zone: string) => startOfWeek(new Date(now), zone).toISOString();

describe("startOfWeek", () => {
  it("is Monday 00:00 in the zone, not in UTC", () => {
    // Monday 00:00 in Kolkata is Sunday 18:30 UTC.
    expect(week("2026-12-20T18:30:00Z", "Asia/Kolkata")).toBe("2026-12-20T18:30:00.000Z");
    expect(week("2026-12-20T18:29:59Z", "Asia/Kolkata")).toBe("2026-12-13T18:30:00.000Z");
    expect(week("2026-12-20T18:30:00Z", "UTC")).toBe("2026-12-14T00:00:00.000Z");
  });

  it("keeps local midnight across a daylight-saving change", () => {
    // Europe/London moves forward on Sunday 29 March 2026: that week began on GMT, the next on BST.
    expect(week("2026-03-29T12:00:00Z", "Europe/London")).toBe("2026-03-23T00:00:00.000Z");
    expect(week("2026-03-30T12:00:00Z", "Europe/London")).toBe("2026-03-29T23:00:00.000Z");
  });
});

describe("calendar windows across a clock change", () => {
  it("finds next Monday 00:00 when the week has an extra hour, or one fewer", () => {
    expect(startOfNextWeek(new Date("2026-10-21T12:00:00Z"), "Europe/London").toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(startOfNextWeek(new Date("2026-03-25T12:00:00Z"), "Europe/London").toISOString()).toBe("2026-03-29T23:00:00.000Z");
  });

  it("lists calendar days, each once", () => {
    const days = lastDays(new Date("2026-10-25T23:30:00Z"), 3, "Europe/London");
    expect(days).toEqual(["2026-10-23", "2026-10-24", "2026-10-25"]);
  });
});
