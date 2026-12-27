/** The storage snapshot, the digest and the purge run at a fixed UTC time, whatever time zone the server is in. */
import { describe, expect, it, vi } from "vitest";

const { upserts } = vi.hoisted(() => ({ upserts: [] as { id: string; repeat: Record<string, unknown> }[] }));
vi.mock("bullmq", () => ({
  Worker: class {},
  Queue: class {
    upsertJobScheduler(id: string, repeat: Record<string, unknown>) {
      upserts.push({ id, repeat });
    }
  },
}));

const { scheduleStorageSnapshot } = await import("./billing/storage-snapshot-worker.js");
const { scheduleDailyDigest } = await import("./digest/digest-worker.js");
const { schedulePurge } = await import("./purge/purge-worker.js");

describe("the daily schedules name their time zone", () => {
  it.each([
    ["storage-snapshot", "5 8 * * *", scheduleStorageSnapshot],
    ["daily-digest", "*/15 * * * *", scheduleDailyDigest],
    ["media-purge", "20 3 * * *", schedulePurge],
  ] as const)("%s", async (id, pattern, schedule) => {
    upserts.length = 0;
    await schedule({});
    expect(upserts).toEqual([{ id, repeat: { pattern, tz: "UTC" } }]);
  });
});
