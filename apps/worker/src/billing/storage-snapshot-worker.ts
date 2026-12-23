/**
 * The daily storage snapshot and its alerts (B7-PLAN §5.4, §5.5). At 08:05 UTC,
 * beside the digest: an alert mail that falls into the owner's quiet hours is
 * suppressed for good, so it does not run at night. Safe to repeat.
 */
import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { snapshotAllStorage } from "./metering.js";

export const STORAGE_SNAPSHOT_QUEUE_NAME = "storage-snapshot";

export function createStorageSnapshotWorker(options: { connection: ConnectionOptions; db: Database }) {
  return new Worker<unknown, number>(STORAGE_SNAPSHOT_QUEUE_NAME, () => snapshotAllStorage(options.db), {
    connection: options.connection,
    concurrency: 1,
  });
}

export async function scheduleStorageSnapshot(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(STORAGE_SNAPSHOT_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "storage-snapshot",
    { pattern: "5 8 * * *", tz: "UTC" },
    {
      name: "storage-snapshot",
      opts: { attempts: 5, backoff: { type: "exponential", delay: 60_000 }, removeOnComplete: 20, removeOnFail: 50 },
    },
  );
  return queue;
}
