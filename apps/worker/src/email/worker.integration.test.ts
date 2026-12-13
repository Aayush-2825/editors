import { Queue, QueueEvents } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { createSmtpTransport } from "./transport.js";
import { EMAIL_QUEUE_NAME, type EmailJobPayload } from "./types.js";
import { createEmailWorker } from "./worker.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
// An IP, not "localhost": nodemailer resolves names over DNS, which can time out locally.
const SMTP_HOST = process.env.SMTP_HOST ?? "127.0.0.1";
const SMTP_PORT = Number(process.env.SMTP_PORT ?? 1025);
const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? "http://localhost:8025";

describe("worker BullMQ + Mailpit live integration", () => {
  const queueRedis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
  const eventsRedis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
  const workerRedis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const queue = new Queue<EmailJobPayload>(EMAIL_QUEUE_NAME, { connection: queueRedis });
  const queueEvents = new QueueEvents(EMAIL_QUEUE_NAME, { connection: eventsRedis });
  const transport = createSmtpTransport({
    smtpHost: SMTP_HOST,
    smtpPort: SMTP_PORT,
    smtpUser: "",
    smtpPass: "",
    smtpSecure: false,
  });

  const worker = createEmailWorker({
    connection: workerRedis,
    transport,
    fromAddress: "noreply@studio.test",
    concurrency: 1,
  });

  afterAll(async () => {
    await worker.close();
    await queueEvents.close();
    await queue.close();
    transport.close?.();
    await Promise.all([queueRedis.quit(), eventsRedis.quit(), workerRedis.quit()]);
  });

  it("dispatches an email job through Redis BullMQ and delivers it to Mailpit", async () => {
    const tag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const recipient = `worker-test-${tag}@studio.test`;

    const job = await queue.add("two_factor_otp", {
      type: "two_factor_otp",
      to: recipient,
      userName: "Worker Test",
      otp: "918273",
      expiresInMinutes: 5,
    });

    const result = await job.waitUntilFinished(queueEvents, 10_000);
    expect(result).toMatchObject({ type: "two_factor_otp" });

    const res = await fetch(
      `${MAILPIT_API_URL}/api/v1/search?query=${encodeURIComponent(recipient)}`,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      messages?: Array<{ ID: string; Subject: string; To?: Array<{ Address: string }> }>;
    };

    const matched = data.messages?.find((m) =>
      m.To?.some((addr) => addr.Address.toLowerCase() === recipient.toLowerCase()),
    );
    expect(matched).toBeDefined();
    expect(matched?.Subject).toBe("Your two-factor verification code");

    if (matched?.ID) {
      await fetch(`${MAILPIT_API_URL}/api/v1/messages`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ IDs: [matched.ID] }),
      });
    }
  });
});
