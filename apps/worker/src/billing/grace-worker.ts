/**
 * Hourly grace enforcement (§4.4): workspaces with a plan invoice past its
 * grace period move to read-only, and storage purchases unpaid after 7 days
 * are voided (B7a). Safe to repeat.
 */
import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { enforceOverdueGracePeriods, voidStaleStorageInvoicesOf } from "./metering.js";

export const GRACE_QUEUE_NAME = "billing-grace";

export interface GraceJobResult {
  /** Workspaces locked this run. */
  readonly locked: string[];
  /** Storage invoices voided this run. */
  readonly voided: string[];
}

export function createGraceWorker(options: { connection: ConnectionOptions; db: Database }) {
  return new Worker<GraceJobResult>(
    GRACE_QUEUE_NAME,
    async () => ({
      locked: await enforceOverdueGracePeriods(options.db),
      voided: await voidStaleStorageInvoicesOf(options.db),
    }),
    { connection: options.connection, concurrency: 1 },
  );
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
