/** B7d: one hard stop, compared in bytes. */
import { describe, expect, it } from "vitest";
import { computeStorageQuotaState, storageHardStopBytes } from "./phase7.js";

describe("storageHardStopBytes", () => {
  it.each([
    [500_000_000_000, 10, 550_000_000_000],
    [500_000_000_000, 0, 500_000_000_000],
    [1_000, 25, 1_250],
    // 100 * 1.15 is 114.99999999999999 in floating point.
    [100, 15, 115],
    // Whole bytes only.
    [101, 10, 111],
  ])("quota %i, burst %i: %i", (storageQuotaBytes, burstPercent, stop) => {
    expect(storageHardStopBytes({ storageQuotaBytes, burstPercent })).toBe(stop);
  });
});

describe("computeStorageQuotaState", () => {
  const level = (billedBytes: number, burstPercent = 10) =>
    computeStorageQuotaState({ billedBytes, storageQuotaBytes: 100_000, burstPercent, overageEnabled: false });

  it("judges in bytes what the percentage would round up", () => {
    // 109.5% and up rounds to 110.
    expect(level(109_999)).toEqual({ percentUsed: 110, level: "limit_100", uploadsBlocked: false });
    expect(level(110_000)).toEqual({ percentUsed: 110, level: "blocked_110", uploadsBlocked: true });
    expect(level(99_999).level).toBe("warning_80");
    expect(level(79_999).level).toBe("ok");
  });

  it("follows the plan's burst", () => {
    expect(level(110_000, 20).level).toBe("limit_100");
    expect(level(120_000, 20).level).toBe("blocked_110");
    expect(level(100_000, 0).level).toBe("blocked_110");
  });
});
