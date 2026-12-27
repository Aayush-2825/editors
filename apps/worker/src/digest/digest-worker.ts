import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { MailTransport } from "../email/transport.js";
import { runDailyDigests } from "@repo/events/consumers";
import { DIGEST_QUEUE_NAME, renderDigestEmail } from "./digest-service.js";

export interface DigestWorkerOptions {
  connection: ConnectionOptions;
  db: Database;
  transport: MailTransport;
  fromAddress: string;
  concurrency?: number;
}

export interface DigestResult {
  emails: number;
}

/**
 * Sends the daily digest to whoever is due at this run. A day is claimed per person before
 * the mail, so a retried job or a second worker sends nothing twice.
 */
export function createDigestWorker(options: DigestWorkerOptions) {
  return new Worker<DigestResult>(
    DIGEST_QUEUE_NAME,
    async () => ({
      emails: await runDailyDigests({
        db: options.db,
        send: (digest) =>
          options.transport.sendMail({ from: options.fromAddress, to: digest.email, ...renderDigestEmail(digest) }),
      }),
    }),
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 1,
    },
  );
}

/**
 * Looks every quarter hour: 08:00 comes at a different instant in each person's zone, and
 * zones differ by quarter hours.
 */
export async function scheduleDailyDigest(
  connection: ConnectionOptions,
): Promise<Queue> {
  const queue = new Queue(DIGEST_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "daily-digest",
    { pattern: "*/15 * * * *", tz: "UTC" },
    {
      name: "daily-digest",
      opts: {
        removeOnComplete: 20,
        removeOnFail: 50,
      },
    },
  );
  return queue;
}
