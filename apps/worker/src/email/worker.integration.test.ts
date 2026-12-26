import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSmtpTransport } from "./transport.js";
import { EMAIL_QUEUE_NAME, type EmailJobPayload } from "./types.js";
import { createEmailWorker, forgetFinishedMail } from "./worker.js";

// Use 127.0.0.1 rather than "localhost" so IPv6/DNS resolution does not stall locally.
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const SMTP_HOST = process.env.SMTP_HOST ?? "127.0.0.1";
const SMTP_PORT = Number(process.env.SMTP_PORT ?? 1025);
const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? "http://127.0.0.1:8025";

describe("worker BullMQ + Mailpit live integration", () => {
  const queueRedis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });
  const workerRedis = new Redis(REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  });

  const queue = new Queue<EmailJobPayload>(EMAIL_QUEUE_NAME, { connection: queueRedis });
  const transport = createSmtpTransport({
    smtpHost: SMTP_HOST,
    smtpPort: SMTP_PORT,
    smtpUser: "",
    smtpPass: "",
    smtpSecure: false,
  });

  const worker = createEmailWorker({
    connection: workerRedis,
    transport: {
      ...transport,
      // A mail server may quote what it refused.
      sendMail: async (mail) => {
        if (mail.to.startsWith("refused-")) throw new Error(`550 refused: ${mail.text}`);
        return transport.sendMail(mail);
      },
    },
    fromAddress: "noreply@studio.test",
    concurrency: 1,
  });

  /** What the worker said of each job: one that is done is no longer in Redis to be asked. */
  const outcomes = new Map<string, unknown>();
  worker.on("completed", (job, result) => void outcomes.set(job.id!, result));
  worker.on("failed", (job, err) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) outcomes.set(job.id!, err);
  });
  const outcomeOf = (id: string) => vi.waitFor(() => (expect(outcomes.has(id)).toBe(true), outcomes.get(id)), { timeout: 10_000, interval: 20 });

  beforeAll(async () => {
    await Promise.all([
      queue.waitUntilReady(),
      worker.waitUntilReady(),
    ]);
  });

  afterAll(async () => {
    await worker.close();
    await queue.close();
    transport.close?.();
    await Promise.all([queueRedis.quit(), workerRedis.quit()]);
  });

  it("dispatches an email job through Redis BullMQ and delivers it to Mailpit", async () => {
    const tag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const recipient = `worker-test-${tag}@studio.test`;
    let matchedId: string | undefined;

    try {
      const job = await queue.add("two_factor_otp", {
        type: "two_factor_otp",
        to: recipient,
        userName: "Worker Test",
        otp: "918273",
        expiresInMinutes: 5,
      });

      expect(await outcomeOf(job.id!)).toMatchObject({ type: "two_factor_otp" });
      // The producer keeps the last 500 done jobs; not one that holds a code.
      expect(await queue.getJob(job.id!)).toBeUndefined();

      const matched = await vi.waitFor(
        async () => {
          const res = await fetch(
            `${MAILPIT_API_URL}/api/v1/search?query=${encodeURIComponent(recipient)}`,
          );
          expect(res.status).toBe(200);
          const data = (await res.json()) as {
            messages?: Array<{ ID: string; Subject: string; To?: Array<{ Address: string }> }>;
          };

          const found = data.messages?.find((m) =>
            m.To?.some((addr) => addr.Address.toLowerCase() === recipient.toLowerCase()),
          );
          expect(found).toBeDefined();
          return found!;
        },
        { timeout: 5_000, interval: 50 },
      );

      matchedId = matched.ID;
      expect(matched.Subject).toBe("Your two-factor verification code");
    } finally {
      if (matchedId) {
        await fetch(`${MAILPIT_API_URL}/api/v1/messages`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ IDs: [matchedId] }),
        });
      }
    }
  });

  const kept = { attempts: 2, removeOnComplete: 500, removeOnFail: 1_000 };
  const hashOf = async (id: string) => JSON.stringify(await queueRedis.hgetall(queue.toKey(id)));

  it.each([
    ["a code", { type: "email_otp", otp: "731946" }, "731946"],
    ["a reset link", { type: "password_reset", resetUrl: "https://app.test/reset?token=s3cr3t-t0ken" }, "s3cr3t-t0ken"],
    ["an invitation", { type: "workspace_invite", workspaceName: "W", inviterName: "I", role: "editor", inviteUrl: "https://app.test/invite?id=inv-9f3" }, "inv-9f3"],
  ])("keeps a mail that could not be sent without %s", async (_name, data, secret) => {
    const to = `refused-${Date.now()}@studio.test`;
    const job = await queue.add(data.type, { ...data, to } as EmailJobPayload, kept);
    expect(((await outcomeOf(job.id!)) as Error).message).not.toContain(secret);
    await vi.waitFor(async () => {
      const failed = await queue.getJob(job.id!);
      expect(failed?.data).toEqual({ type: data.type, to });
      expect(failed?.failedReason).toContain("550 refused");
      expect(await hashOf(job.id!)).not.toContain(secret);
    });
    await queue.remove(job.id!);
  });

  it("still has the code for the second try", async () => {
    const tag = Date.now();
    const job = await queue.add("email_otp", { type: "email_otp", to: `refused-${tag}@studio.test`, otp: "550173" }, { ...kept, backoff: { type: "fixed", delay: 60_000 } });
    await vi.waitFor(async () => expect(await job.getState()).toBe("delayed"), { timeout: 5_000 });
    expect((await queue.getJob(job.id!))?.data).toMatchObject({ otp: "550173" });
    await queue.remove(job.id!);
  });

  it("clears what earlier workers left: sent mail goes, mail that failed loses its secrets", async () => {
    await worker.pause();
    try {
      // As the worker before this one finished them.
      const [sent, failed] = [
        await queue.add("email_otp", { type: "email_otp", to: "sent@studio.test", otp: "111222" }, { removeOnComplete: 500 }),
        await queue.add("email_otp", { type: "email_otp", to: "failed@studio.test", otp: "333444" }, { removeOnFail: 500 }),
      ];
      for (const [job, set, field] of [[sent, "completed", "returnvalue"], [failed, "failed", "failedReason"]] as const) {
        await queueRedis.lrem(queue.toKey("wait"), 0, job.id!);
        await queueRedis.lrem(queue.toKey("paused"), 0, job.id!);
        await queueRedis.hset(queue.toKey(job.id!), field, JSON.stringify("x"), "finishedOn", Date.now() - 1000);
        await queueRedis.zadd(queue.toKey(set), Date.now() - 1000, job.id!);
      }
      await forgetFinishedMail(queue);
      expect(await queue.getJob(sent.id!)).toBeUndefined();
      expect((await queue.getJob(failed.id!))?.data).toEqual({ type: "email_otp", to: "failed@studio.test" });
      await queue.remove(failed.id!);
    } finally {
      worker.resume();
    }
  });
});
