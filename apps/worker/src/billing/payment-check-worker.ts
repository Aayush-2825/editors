/**
 * The daily question to Stripe and Razorpay about payment pages no signed
 * message has settled. It never pays an invoice. Safe to repeat.
 */
import type { PageCheckers } from "@repo/commands";
import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { checkPaymentPagesOf } from "./metering.js";

export const PAYMENT_CHECK_QUEUE_NAME = "billing-provider-check";

export function createPaymentCheckWorker(options: { connection: ConnectionOptions; db: Database; pages: PageCheckers }) {
  return new Worker(
    PAYMENT_CHECK_QUEUE_NAME,
    async () => {
      const failed: string[] = [];
      const seenPaid = await checkPaymentPagesOf(options.db, options.pages, (workspaceId) => void failed.push(workspaceId));
      return { seenPaid, failed };
    },
    { connection: options.connection, concurrency: 1 },
  );
}

export async function schedulePaymentCheck(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(PAYMENT_CHECK_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "provider-check",
    { pattern: "30 3 * * *" },
    { name: "provider-check", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}
