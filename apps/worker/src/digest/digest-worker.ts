import type { Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { MailTransport } from "../email/transport.js";
import {
  collectDailyDigests,
  DIGEST_QUEUE_NAME,
  renderDigestEmail,
} from "./digest-service.js";

export interface DigestWorkerOptions {
  connection: ConnectionOptions;
  db: Database;
  transport: MailTransport;
  fromAddress: string;
  concurrency?: number;
}

export interface DigestResult {
  recipients: number;
  emails: number;
}

/**
 * Sends the daily deadline digest.
 *
 * The job is idempotent per run: digests are rebuilt from the database on
 * every run, so a retried job never sends the same list twice in one day
 * unless the digest window changed.
 */
export function createDigestWorker(options: DigestWorkerOptions) {
  return new Worker<DigestResult>(
    DIGEST_QUEUE_NAME,
    async () => {
      const digests = await collectDailyDigests(options.db);
      let emails = 0;
      for (const digest of digests) {
        const rendered = renderDigestEmail(digest);
        await options.transport.sendMail({
          from: options.fromAddress,
          to: digest.email,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
        });
        emails += 1;
      }
      return { recipients: digests.length, emails };
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 1,
    },
  );
}

/**
 * Registers the daily digest schedule (08:00 UTC) on the shared connection.
 */
export async function scheduleDailyDigest(
  connection: ConnectionOptions,
): Promise<Queue> {
  const queue = new Queue(DIGEST_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "daily-digest",
    { pattern: "0 8 * * *", tz: "UTC" },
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
