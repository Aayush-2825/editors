import type { Digest, DigestSection } from "@repo/events/consumers";

export const DIGEST_QUEUE_NAME = "notification-digests" as const;

const HEADINGS: Record<DigestSection, string> = {
  reviews: "Reviews waiting for you",
  mentions: "Unread mentions",
  replies: "Replies to you",
  tasks: "Due today and overdue",
};

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char] ?? char,
  );

export function renderDigestEmail(digest: Digest): { subject: string; html: string; text: string } {
  const subject = `Your daily Codec Studio digest — ${digest.lines.length} item${digest.lines.length === 1 ? "" : "s"}`;
  const sections = (Object.keys(HEADINGS) as DigestSection[])
    .map((section) => ({ heading: HEADINGS[section], lines: digest.lines.filter((line) => line.section === section) }))
    .filter((section) => section.lines.length > 0);

  const html = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8" /></head>',
    '<body style="margin:0;padding:24px;background:#0A0A0A;color:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:500;">${escapeHtml(subject)}</h1>`,
    `<p style="margin:0 0 16px;color:#a1a1aa;font-size:14px;">Hi ${escapeHtml(digest.name)}, here is today in ${escapeHtml(digest.workspaceName)}.</p>`,
    ...sections.map(
      (section) =>
        `<h2 style="margin:16px 0 8px;font-size:15px;font-weight:500;">${section.heading}</h2><ul style="margin:0;padding-left:18px;">${section.lines
          .map((line) => `<li style="margin:0 0 8px;line-height:1.5;color:#d4d4d8;">${escapeHtml(line.text)}</li>`)
          .join("")}</ul>`,
    ),
    '<p style="margin:20px 0 0;color:#71717a;font-size:12px;">Codec Studio · daily digest</p>',
    "</body></html>",
  ].join("");

  const text = [
    `Hi ${digest.name}, here is today in ${digest.workspaceName}.`,
    ...sections.flatMap((section) => ["", section.heading, ...section.lines.map((line) => `- ${line.text}`)]),
  ].join("\n");

  return { subject, html, text };
}
