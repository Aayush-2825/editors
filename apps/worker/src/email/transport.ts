import nodemailer from "nodemailer";
import type { WorkerEnv } from "../env.js";

export interface SendMailInput {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Sent as the Message-ID header, so a repeat send is recognisable (`email_deliveries.id`). */
  messageId?: string;
  /** Where one POST stops these mails (RFC 8058); mail programs show it as their own button. */
  unsubscribeUrl?: string;
}

export interface MailTransport {
  sendMail(input: SendMailInput): Promise<{ messageId?: string }>;
  verify?(): Promise<void>;
  close?(): void;
}

export function createSmtpTransport(
  env: Pick<WorkerEnv, "smtpHost" | "smtpPort" | "smtpUser" | "smtpPass" | "smtpSecure">,
): MailTransport {
  const hasAuth = env.smtpUser.length > 0 && env.smtpPass.length > 0;
  const transporter = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    ...(hasAuth
      ? {
          auth: {
            user: env.smtpUser,
            pass: env.smtpPass,
          },
        }
      : {}),
  });

  return {
    async sendMail(input: SendMailInput) {
      const info = await transporter.sendMail({
        from: input.from,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        ...(input.messageId ? { messageId: `<${input.messageId}@codec.local>` } : {}),
        ...(input.unsubscribeUrl
          ? { headers: { "List-Unsubscribe": `<${input.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }
          : {}),
      });
      return { messageId: info.messageId };
    },
    async verify() {
      await transporter.verify();
    },
    close() {
      transporter.close();
    },
  };
}
