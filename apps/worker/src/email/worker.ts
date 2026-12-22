import { Worker, type ConnectionOptions, type Job } from "bullmq";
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

export function createEmailWorker(
  options: CreateEmailWorkerOptions,
): Worker<EmailJobPayload, EmailWorkerResult> {
  const processor = createEmailProcessor(options.transport, options.fromAddress, options.db);

  const worker = new Worker<EmailJobPayload, EmailWorkerResult>(
    EMAIL_QUEUE_NAME,
    async (job) => processor(job),
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 5,
    },
  );

  return worker;
}
