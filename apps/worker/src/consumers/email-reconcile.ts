/**
 * Nightly email reconciliation (§6.5): deliveries still `sending` after an hour
 * (the worker died between the claim and the mark) become `unknown`, with an
 * `[alert]`. They are never resent.
 */
import type { Database } from "@repo/db";
import { markStaleEmailDeliveriesUnknown } from "@repo/db/outbox";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const EMAIL_RECONCILE_QUEUE_NAME = "email-reconcile";
export const STALE_SENDING_SECONDS = 3600;

export async function reconcileSendingEmails(
  db: Database,
  log: (message: string) => void = console.error,
  olderThanSeconds = STALE_SENDING_SECONDS,
): Promise<number> {
  const stale = await markStaleEmailDeliveriesUnknown(db, olderThanSeconds);
  for (const row of stale) {
    log(
      `[alert] [worker] Email delivery ${row.id} (event ${row.eventId}, ${row.template}) was still sending after ${olderThanSeconds}s; marked unknown, not resent`,
    );
  }
  return stale.length;
}

export function createEmailReconcileWorker(options: { connection: ConnectionOptions; db: Database }) {
  return new Worker<unknown, number>(EMAIL_RECONCILE_QUEUE_NAME, () => reconcileSendingEmails(options.db), {
    connection: options.connection,
    concurrency: 1,
  });
}

export async function scheduleEmailReconcile(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(EMAIL_RECONCILE_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "email-reconcile",
    { pattern: "30 3 * * *" },
    { name: "email-reconcile", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}
