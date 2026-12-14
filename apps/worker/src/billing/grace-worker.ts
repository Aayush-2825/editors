/**
 * Hourly grace enforcement (§4.4): workspaces with an invoice past its grace
 * period move to read-only. Safe to repeat.
 */
import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { enforceOverdueGracePeriods } from "./metering.js";

export const GRACE_QUEUE_NAME = "billing-grace";

export function createGraceWorker(options: { connection: ConnectionOptions; db: Database }) {
  return new Worker<string[]>(GRACE_QUEUE_NAME, () => enforceOverdueGracePeriods(options.db), {
    connection: options.connection,
    concurrency: 1,
  });
}

export async function scheduleGraceCheck(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(GRACE_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "grace-check",
    { pattern: "0 * * * *" },
    { name: "grace-check", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}
