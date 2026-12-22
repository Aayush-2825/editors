import type { EmailJobPayload, RenderedEmail } from "./types.js";

const HTML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

export function sanitizeHttpUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    // Fall through to safe anchor
  }
  return "#";
}

const COLOUR_BAR_SEGMENTS = [
  "#F97316",
  "#EAB308",
  "#22C55E",
  "#14B8A6",
  "#3B82F6",
  "#8B5CF6",
  "#EC4899",
  "#EF4444",
] as const;

function renderColourBarStrip(): string {
  const cells = COLOUR_BAR_SEGMENTS.map(
    (hex) => `<td style="height:3px;width:12.5%;background:${hex};font-size:0;line-height:0;">&nbsp;</td>`,
  ).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>${cells}</tr></table>`;
}

function wrapEmailLayout(title: string, bodyHtml: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    '<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>',
    '<body style="margin:0;padding:32px 16px;background:#0A0A0A;color:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">',
    '<tr><td align="center">',
    '<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#111111;border:1px solid #262626;border-radius:4px;overflow:hidden;border-collapse:separate;">',
    `<tr><td>${renderColourBarStrip()}</td></tr>`,
    '<tr><td style="padding:24px 28px 0 28px;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>',
    '<td style="width:18px;height:18px;background:#D92D27;border-radius:3px;text-align:center;vertical-align:middle;font-family:monospace;font-size:11px;font-weight:700;color:#FFFFFF;">C</td>',
    '<td style="padding-left:10px;font-size:13px;font-weight:500;letter-spacing:-0.01em;color:#FAFAFA;">Codec Studio</td>',
    "</tr></table>",
    "</td></tr>",
    '<tr><td style="padding:20px 28px 28px 28px;">',
    `<h1 style="margin:0 0 16px;font-size:22px;font-weight:500;line-height:1.25;letter-spacing:-0.025em;color:#FAFAFA;">${escapeHtml(title)}</h1>`,
    bodyHtml,
    '<hr style="border:none;border-top:1px solid #262626;margin:28px 0 16px;" />',
    '<p style="margin:0;font-size:12px;line-height:1.5;color:#71717A;">Codec Studio &middot; Account &amp; workspace notifications</p>',
    "</td></tr>",
    "</table>",
    "</td></tr>",
    "</table>",
    "</body>",
    "</html>",
  ].join("");
}

function renderActionButton(label: string, href: string): string {
  const safeHref = escapeHtml(sanitizeHttpUrl(href));
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;border-collapse:collapse;"><tr><td style="background:#D92D27;border-radius:4px;"><a href="${safeHref}" style="display:inline-block;padding:12px 20px;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:500;line-height:1;">${escapeHtml(label)}</a></td></tr></table>`;
}

function renderOtpBlock(otp: string): string {
  return `<div style="margin:20px 0;padding:16px 20px;background:#181818;border:1px solid #262626;border-left:3px solid #D92D27;border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:28px;font-weight:600;letter-spacing:6px;text-align:center;color:#FAFAFA;font-variant-numeric:tabular-nums;">${escapeHtml(otp)}</div>`;
}

export function renderEmailTemplate(payload: EmailJobPayload): RenderedEmail {
  switch (payload.type) {
    case "workspace_invite": {
      const workspaceName = escapeHtml(payload.workspaceName);
      const inviterName = escapeHtml(payload.inviterName);
      const role = escapeHtml(payload.role.replace(/_/g, " "));
      const expires = payload.expiresInDays ?? 7;
      const safeUrl = sanitizeHttpUrl(payload.inviteUrl);
      const subject = `You're invited to join ${payload.workspaceName}`;

      const html = wrapEmailLayout(
        `Join ${payload.workspaceName}`,
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${inviterName} invited you to join <strong>${workspaceName}</strong> as <strong>${role}</strong>.</p>`,
          renderActionButton("Accept Invitation", safeUrl),
          `<p style="margin:0;font-size:13px;color:#a1a1aa;">This invitation expires in ${expires} day${expires === 1 ? "" : "s"}. If the button doesn't work, copy this link: ${escapeHtml(safeUrl)}</p>`,
        ].join(""),
      );

      const text = [
        `${payload.inviterName} invited you to join ${payload.workspaceName} as ${payload.role.replace(/_/g, " ")}.`,
        `Accept invitation: ${safeUrl}`,
        `This invitation expires in ${expires} day${expires === 1 ? "" : "s"}.`,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "email_verification": {
      const greeting = payload.userName ? `Hi ${escapeHtml(payload.userName)},` : "Hi,";
      const safeUrl = sanitizeHttpUrl(payload.verificationUrl);
      const subject = "Verify your email address";

      const html = wrapEmailLayout(
        "Verify your email",
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">Confirm your email address to finish activating your workspace account.</p>`,
          renderActionButton("Verify Email", safeUrl),
          `<p style="margin:0;font-size:13px;color:#a1a1aa;">Link: ${escapeHtml(safeUrl)}</p>`,
        ].join(""),
      );

      const text = [
        payload.userName ? `Hi ${payload.userName},` : "Hi,",
        "Confirm your email address to activate your workspace account:",
        safeUrl,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "password_reset": {
      const greeting = payload.userName ? `Hi ${escapeHtml(payload.userName)},` : "Hi,";
      const safeUrl = sanitizeHttpUrl(payload.resetUrl);
      const subject = "Reset your password";

      const html = wrapEmailLayout(
        "Reset your password",
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">We received a request to reset your password. Active sessions will be revoked when you set a new password.</p>`,
          renderActionButton("Reset Password", safeUrl),
          `<p style="margin:0;font-size:13px;color:#a1a1aa;">If you did not request this, you can safely ignore this email. Link: ${escapeHtml(safeUrl)}</p>`,
        ].join(""),
      );

      const text = [
        payload.userName ? `Hi ${payload.userName},` : "Hi,",
        "Reset your password using the link below (if you did not request this, ignore this email):",
        safeUrl,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "two_factor_otp": {
      const greeting = payload.userName ? `Hi ${escapeHtml(payload.userName)},` : "Hi,";
      const minutes = payload.expiresInMinutes ?? 5;
      const subject = "Your two-factor verification code";

      const html = wrapEmailLayout(
        "Two-factor verification code",
        [
          `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#D4D4D8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#D4D4D8;">Use the verification code below to complete your sign-in:</p>`,
          renderOtpBlock(payload.otp),
          `<p style="margin:0;font-size:12px;color:#A1A1AA;">This code expires in ${minutes} minute${minutes === 1 ? "" : "s"}.</p>`,
        ].join(""),
      );

      const text = [
        payload.userName ? `Hi ${payload.userName},` : "Hi,",
        `Your two-factor verification code is: ${payload.otp}`,
        `This code expires in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "email_change_confirmation": {
      const greeting = payload.userName ? `Hi ${escapeHtml(payload.userName)},` : "Hi,";
      const safeUrl = sanitizeHttpUrl(payload.confirmationUrl);
      const subject = "Confirm your email change";

      const html = wrapEmailLayout(
        "Confirm your email change",
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">Confirm your request to update the email address on your account.</p>`,
          renderActionButton("Confirm Email Change", safeUrl),
          `<p style="margin:0;font-size:13px;color:#a1a1aa;">Link: ${escapeHtml(safeUrl)}</p>`,
        ].join(""),
      );

      const text = [
        payload.userName ? `Hi ${payload.userName},` : "Hi,",
        "Confirm your email change request:",
        safeUrl,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "magic_link": {
      const greeting = payload.userName ? `Hi ${escapeHtml(payload.userName)},` : "Hi,";
      const safeUrl = sanitizeHttpUrl(payload.magicLinkUrl);
      const minutes = payload.expiresInMinutes ?? 5;
      const subject = "Your magic sign-in link";

      const html = wrapEmailLayout(
        "Sign in with your magic link",
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">Use the button below to sign in to your studio workspace. This link can only be used once.</p>`,
          renderActionButton("Sign In with Magic Link", safeUrl),
          `<p style="margin:0;font-size:13px;color:#a1a1aa;">This link expires in ${minutes} minute${minutes === 1 ? "" : "s"}. If the button doesn't work, copy this URL: ${escapeHtml(safeUrl)}</p>`,
        ].join(""),
      );

      const text = [
        payload.userName ? `Hi ${payload.userName},` : "Hi,",
        `Sign in using your single-use magic link (expires in ${minutes} minute${minutes === 1 ? "" : "s"}):`,
        safeUrl,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "email_otp": {
      const greeting = payload.userName ? `Hi ${escapeHtml(payload.userName)},` : "Hi,";
      const minutes = payload.expiresInMinutes ?? 5;
      const subject = "Your sign-in verification code";

      const html = wrapEmailLayout(
        "Your sign-in code",
        [
          `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#D4D4D8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#D4D4D8;">Enter this 6-digit verification code to sign in to your workspace:</p>`,
          renderOtpBlock(payload.otp),
          `<p style="margin:0;font-size:12px;color:#A1A1AA;">This code expires in ${minutes} minute${minutes === 1 ? "" : "s"}. If you did not request it, you can ignore this email.</p>`,
        ].join(""),
      );

      const text = [
        payload.userName ? `Hi ${payload.userName},` : "Hi,",
        `Your sign-in verification code is: ${payload.otp}`,
        `This code expires in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      ].join("\n\n");

      return { subject, html, text };
    }

    case "notification_email": {
      const greeting = payload.recipientName
        ? `Hi ${escapeHtml(payload.recipientName)},`
        : "Hi,";
      const safeUrl = payload.linkUrl
        ? sanitizeHttpUrl(payload.linkUrl)
        : undefined;

      const html = wrapEmailLayout(
        payload.subject,
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${greeting}</p>`,
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${escapeHtml(payload.body)}</p>`,
          safeUrl ? renderActionButton("Open in Codec Studio", safeUrl) : "",
          `<p style="margin:0;font-size:12px;color:#71717a;">Notification type: ${escapeHtml(payload.notificationType)}</p>`,
        ].join(""),
      );

      const text = [
        payload.recipientName ? `Hi ${payload.recipientName},` : "Hi,",
        payload.body,
        safeUrl ? `Open in Codec Studio: ${safeUrl}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      return { subject: payload.subject, html, text };
    }

    case "guest_code": {
      const subject = `Your code for ${payload.workspaceName}`;
      const why = `Enter it on the shared page to confirm this address. It works for 10 minutes, only in the browser that asked for it.`;
      const ignore = "If you did not ask for it, you can ignore this email.";
      const html = wrapEmailLayout(
        "Your code",
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">Here is your code for ${escapeHtml(payload.workspaceName)}:</p>`,
          renderOtpBlock(payload.code),
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${why}</p>`,
          `<p style="margin:0;font-size:12px;color:#A1A1AA;">${ignore}</p>`,
        ].join(""),
      );
      return { subject, html, text: [`Your code for ${payload.workspaceName} is: ${payload.code}`, why, ignore].join("\n\n") };
    }

    case "guest_notification": {
      const [link, stop] = [sanitizeHttpUrl(payload.linkUrl), sanitizeHttpUrl(payload.stopUrl)];
      const passcode = payload.hasPasscode ? "The link asks for a passcode. If you do not have it, ask the person who sent this to you." : "";
      const html = wrapEmailLayout(
        payload.subject,
        [
          `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${escapeHtml(payload.body)}</p>`,
          passcode && `<p style="margin:0 0 12px;line-height:1.6;color:#d4d4d8;">${passcode}</p>`,
          renderActionButton("Open the review", link),
          `<p style="margin:0;font-size:12px;color:#A1A1AA;"><a href="${escapeHtml(stop)}" style="color:#A1A1AA;">Stop these emails</a></p>`,
        ].join(""),
      );
      const text = [payload.body, passcode, `Open the review: ${link}`, `Stop these emails: ${stop}`].filter(Boolean).join("\n\n");
      return { subject: payload.subject, html, text };
    }

    case "raw": {
      return {
        subject: payload.subject,
        html: payload.html,
        text: payload.text ?? payload.subject,
      };
    }
  }
}
