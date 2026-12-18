export const EMAIL_QUEUE_NAME = "emails" as const;

export type EmailJobPayload =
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
    }
  | {
      type: "notification_email";
      to: string;
      recipientName?: string;
      subject: string;
      body: string;
      linkUrl?: string;
      notificationType: string;
      workspaceId: string;
      userId: string;
    };

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}
