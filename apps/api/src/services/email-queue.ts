import type { SendAuthEmailFn } from "@repo/auth";
import type { AuthEmailPayload } from "@repo/shared";
import { Queue, type ConnectionOptions } from "bullmq";

export const EMAIL_QUEUE_NAME = "emails" as const;

/** Goes from the API to the worker over the queue and nowhere else: never into the outbox, a row or a log. */
export interface GuestCodeMail {
  /** `email_deliveries.id`, which keeps whether it was sent. */
  deliveryId: string;
  workspaceId: string;
  workspaceName: string;
  to: string;
  code: string;
  expiresAt: string;
}

export type WorkerEmailJobPayload =
  | ({ type: "guest_code" } & GuestCodeMail)
  | {
      type: "workspace_invite";
      to: string;
      workspaceName: string;
      inviterName: string;
      role: string;
      inviteUrl: string;
      expiresInDays?: number;
    }
  | {
      type: "email_verification";
      to: string;
      userName?: string;
      verificationUrl: string;
    }
  | {
      type: "password_reset";
      to: string;
      userName?: string;
      resetUrl: string;
    }
  | {
      type: "two_factor_otp";
      to: string;
      userName?: string;
      otp: string;
      expiresInMinutes?: number;
    }
  | {
      type: "email_change_confirmation";
      to: string;
      userName?: string;
      confirmationUrl: string;
    }
  | {
      type: "magic_link";
      to: string;
      userName?: string;
      magicLinkUrl: string;
      expiresInMinutes?: number;
    }
  | {
      type: "email_otp";
      to: string;
      userName?: string;
      otp: string;
      expiresInMinutes?: number;
    }
  | {
      type: "raw";
      to: string;
      subject: string;
      html: string;
      text?: string;
    };

export function mapAuthEmailToWorkerJob(payload: AuthEmailPayload): WorkerEmailJobPayload {
  switch (payload.type) {
    case "workspace_invitation":
      return {
        type: "workspace_invite",
        to: payload.to,
        workspaceName: payload.workspaceName ?? "Workspace",
        inviterName: payload.inviterName ?? "Workspace Admin",
        role: payload.role ?? "editor",
        inviteUrl: payload.url ?? "",
        expiresInDays: 7,
      };
    case "verification":
      return {
        type: "email_verification",
        to: payload.to,
        userName: payload.recipientName,
        verificationUrl: payload.url ?? "",
      };
    case "password_reset":
      return {
        type: "password_reset",
        to: payload.to,
        userName: payload.recipientName,
        resetUrl: payload.url ?? "",
      };
    case "two_factor_otp":
      return {
        type: "two_factor_otp",
        to: payload.to,
        userName: payload.recipientName,
        otp: payload.otp ?? "",
        expiresInMinutes: 5,
      };
    case "email_change_confirmation":
      return {
        type: "email_change_confirmation",
        to: payload.to,
        userName: payload.recipientName,
        confirmationUrl: payload.url ?? "",
      };
    case "magic_link":
      return {
        type: "magic_link",
        to: payload.to,
        userName: payload.recipientName,
        magicLinkUrl: payload.url ?? "",
        expiresInMinutes: 5,
      };
    case "email_otp":
      return {
        type: "email_otp",
        to: payload.to,
        userName: payload.recipientName,
        otp: payload.otp ?? "",
        expiresInMinutes: 5,
      };
  }
}

export interface EmailQueueHandle {
  sendEmail: SendAuthEmailFn;
  /** A guest's code (B6b). */
  sendGuestCode: (mail: GuestCodeMail) => Promise<void>;
  close: () => Promise<void>;
}

export function createBullmqEmailQueue(connection: ConnectionOptions): EmailQueueHandle {
  const queue = new Queue<WorkerEmailJobPayload>(EMAIL_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 2_000,
      },
      removeOnComplete: 500,
      removeOnFail: 1_000,
    },
  });

  return {
    sendEmail: async (payload: AuthEmailPayload) => {
      const jobPayload = mapAuthEmailToWorkerJob(payload);
      await queue.add(jobPayload.type, jobPayload);
    },
    sendGuestCode: async (mail) => {
      // Not kept in Redis once it is done or given up: the job holds the code.
      await queue.add("guest_code", { type: "guest_code", ...mail }, { removeOnComplete: true, removeOnFail: true });
    },
    close: async () => {
      await queue.close();
    },
  };
}
