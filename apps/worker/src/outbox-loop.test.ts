/** The loop around the relay's passes and the watch on its numbers: one at a time, and both can be stopped. */
import type { Database } from "@repo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const outbox = vi.hoisted(() => ({ claim: vi.fn(), stats: vi.fn() }));
vi.mock("@repo/db/outbox", () => ({
  claimOutboxBatch: outbox.claim,
  outboxStats: outbox.stats,
  markOutboxDead: vi.fn(),
  markOutboxFailed: vi.fn(),
  markOutboxPublished: vi.fn(),
}));

import { OUTBOX_STATS_INTERVAL_MS, startWorkerOutboxRelay, watchOutbox } from "./outbox-relay.js";

const db = {} as Database;
const log = vi.fn();
const gate = () => {
  let open!: (value: never[]) => void;
  return { closed: new Promise<never[]>((resolve) => (open = resolve)), open: () => open([]) };
};
beforeEach(() => {
  vi.useFakeTimers();
  outbox.claim.mockReset().mockResolvedValue([]);
  outbox.stats.mockReset().mockResolvedValue({ lagSeconds: 0, pending: 0, dead: 0 });
  log.mockReset();
});
afterEach(() => void vi.useRealTimers());

describe("the relay loop", () => {
  it("skips the seconds a slow pass takes instead of saving them up", async () => {
    const slow = gate();
    outbox.claim.mockReturnValueOnce(slow.closed);
    const relay = startWorkerOutboxRelay({ db, queues: {}, log });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    slow.open();
    await vi.advanceTimersByTimeAsync(0);
    // Not thirty passes at once.
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(outbox.claim).toHaveBeenCalledTimes(4);
    await relay.stop();
  });

  it("goes on after a pass that failed", async () => {
    outbox.claim.mockRejectedValueOnce(new Error("no connection"));
    const relay = startWorkerOutboxRelay({ db, queues: {}, log });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(log.mock.calls.flat().join()).toContain("no connection");
    expect(outbox.claim).toHaveBeenCalledTimes(2);
    await relay.stop();
  });

  it("stops after the pass in flight, but does not wait for one that hangs", async () => {
    const slow = gate();
    outbox.claim.mockReturnValue(slow.closed);
    const relay = startWorkerOutboxRelay({ db, queues: {}, log });
    await vi.advanceTimersByTimeAsync(1_000);
    let isStopped = false;
    const stopping = relay.stop().then(() => (isStopped = true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(isStopped).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(isStopped).toBe(true);
    await stopping;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(outbox.claim).toHaveBeenCalledTimes(1);
  });
});

describe("the watch on the outbox", () => {
  it("asks for the numbers once at a time, and no more once stopped", async () => {
    const slow = gate();
    outbox.stats.mockReturnValueOnce(slow.closed);
    const watch = watchOutbox(db, log);
    await vi.advanceTimersByTimeAsync(OUTBOX_STATS_INTERVAL_MS * 4);
    expect(outbox.stats).toHaveBeenCalledTimes(1);
    slow.open();
    await vi.advanceTimersByTimeAsync(OUTBOX_STATS_INTERVAL_MS);
    expect(outbox.stats).toHaveBeenCalledTimes(2);
    watch.stop();
    await vi.advanceTimersByTimeAsync(OUTBOX_STATS_INTERVAL_MS * 2);
    expect(outbox.stats).toHaveBeenCalledTimes(2);
  });
});
