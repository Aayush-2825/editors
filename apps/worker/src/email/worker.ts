import { Worker, type ConnectionOptions, type Job, type Queue } from "bullmq";
import type { Database } from "@repo/db";
import { deliverGuestCode } from "./guest-code.js";
import { renderEmailTemplate } from "./templates.js";
import type { MailTransport } from "./transport.js";
import { EMAIL_QUEUE_NAME, type EmailJobPayload } from "./types.js";

export interface EmailWorkerResult {
  messageId?: string;
  type: EmailJobPayload["type"];
}

export function isValidEmailJobPayload(data: unknown): data is EmailJobPayload {
  if (!data || typeof data !== "object") {
    return false;
  }

  const record = data as Record<string, unknown>;
  if (typeof record.to !== "string" || !record.to.includes("@")) {
    return false;
  }

  switch (record.type) {
    case "workspace_invite":
      return (
        typeof record.workspaceName === "string" &&
        typeof record.inviterName === "string" &&
        typeof record.role === "string" &&
        typeof record.inviteUrl === "string"
      );
    case "email_verification":
      return typeof record.verificationUrl === "string";
    case "password_reset":
      return typeof record.resetUrl === "string";
    case "two_factor_otp":
      return typeof record.otp === "string" && record.otp.length > 0;
    case "email_change_confirmation":
      return typeof record.confirmationUrl === "string";
    case "magic_link":
      return typeof record.magicLinkUrl === "string" && record.magicLinkUrl.length > 0;
    case "email_otp":
      return typeof record.otp === "string" && record.otp.length > 0;
    case "guest_code":
      return (
        typeof record.code === "string" &&
        /^[0-9]{6}$/.test(record.code) &&
        typeof record.deliveryId === "string" &&
        typeof record.workspaceId === "string" &&
        typeof record.workspaceName === "string" &&
        typeof record.expiresAt === "string"
      );
    case "raw":
      return typeof record.subject === "string" && typeof record.html === "string";
    case "notification_email":
      return (
        typeof record.subject === "string" &&
        typeof record.body === "string" &&
        typeof record.notificationType === "string" &&
        typeof record.workspaceId === "string" &&
        typeof record.userId === "string"
      );
    default:
      return false;
  }
}

export function createEmailProcessor(transport: MailTransport, fromAddress: string, db?: Database) {
  return async function processEmailJob(
    job: Pick<Job<EmailJobPayload>, "id" | "data">,
  ): Promise<EmailWorkerResult> {
    if (!isValidEmailJobPayload(job.data)) {
      throw new Error(`Invalid email job payload for job ${job.id ?? "unknown"}`);
    }

    const { data } = job;
    const rendered = renderEmailTemplate(data);
    const send = () =>
      transport.sendMail({
        from: fromAddress,
        to: data.to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
    let info: { messageId?: string };
    if (data.type === "guest_code") {
      if (!db) throw new Error("guest codes need the database");
      info = await deliverGuestCode(db, data, send);
    } else {
      info = await send();
    }

    return {
      messageId: info.messageId,
      type: data.type,
    };
  };
}

export interface CreateEmailWorkerOptions {
  connection: ConnectionOptions;
  transport: MailTransport;
  /** Guest codes record there whether they were sent. */
  db?: Database;
  fromAddress: string;
  concurrency?: number;
}

/** What opens something in a mail: the codes, the links, and the tokens in those. */
function secretsOf(data: EmailJobPayload): string[] {
  return Object.entries(data).flatMap(([field, value]: [string, unknown]) => {
    if (typeof value !== "string" || value === "") return [];
    if (field === "otp" || field === "code") return [value];
    if (!field.endsWith("Url") || !URL.canParse(value)) return [];
    const url = new URL(value);
    return [value, ...[...url.searchParams.values(), ...url.pathname.split("/")].filter((part) => part.length >= 6)];
  });
}

/** Who it was for and what kind it was is enough to look into a mail that failed. */
const withoutSecrets = ({ type, to }: EmailJobPayload) => ({ type, to }) as EmailJobPayload;

/**
 * Clears what a worker before this one left in Redis: mail that was sent goes, and mail that failed
 * keeps only its kind and address. New jobs are cleared as they end.
 */
export async function forgetFinishedMail(queue: Pick<Queue, "clean" | "getFailed">): Promise<void> {
  await queue.clean(0, 0, "completed");
  for (const job of await queue.getFailed()) if (Object.keys(job.data).length > 2) await job.updateData(withoutSecrets(job.data as EmailJobPayload));
}

export function createEmailWorker(
  options: CreateEmailWorkerOptions,
): Worker<EmailJobPayload, EmailWorkerResult> {
  const processor = createEmailProcessor(options.transport, options.fromAddress, options.db);

  const worker = new Worker<EmailJobPayload, EmailWorkerResult>(
    EMAIL_QUEUE_NAME,
    async (job) => {
      // The producer keeps the last 500; BullMQ reads this when the job ends.
      job.opts.removeOnComplete = true;
      try {
        return await processor(job);
      } catch (err) {
        // BullMQ keeps the message and the stack, and a mail server may quote what it refused.
        const reason = secretsOf(job.data).reduce((text, secret) => text.replaceAll(secret, "[secret]"), err instanceof Error ? err.message : String(err));
        throw new Error(reason);
      }
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 5,
    },
  );

  // Also for a job that kept crashing the worker, which BullMQ fails without running it. Until its last
  // try a job needs what it holds.
  worker.on("failed", (job) => {
    if (!job?.finishedOn && (job?.attemptsMade ?? 0) < (job?.opts.attempts ?? 1)) return;
    void job?.updateData(withoutSecrets(job.data)).catch((err: unknown) => {
      // Already gone: `removeOnFail` took it.
      if (!/missing key/i.test(String(err))) console.error(`[worker] Could not clear the failed email job ${job.id ?? "unknown"}: ${err instanceof Error ? err.message : String(err)}`);
    });
  });

  return worker;
}
