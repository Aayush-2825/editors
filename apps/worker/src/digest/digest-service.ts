import {
  and,
  createRepository,
  eq,
  gt,
  lt,
  notificationPreferences,
  projects,
  tasks,
  users,
  workflowStatuses,
  type Database,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";

export const DIGEST_QUEUE_NAME = "notification-digests" as const;

const DIGEST_WINDOW_HOURS = 48;

export interface DigestLine {
  label: string;
  title: string;
  dueAt: Date | null;
  overdue: boolean;
}

export interface DigestRecipient {
  userId: string;
  email: string;
  name: string;
  workspaceId: string;
  workspaceName: string;
  lines: DigestLine[];
}

const isWithinQuietHours = (
  quietHoursStart: number | null,
  quietHoursEnd: number | null,
  now: Date,
): boolean => {
  if (quietHoursStart === null || quietHoursEnd === null) return false;
  if (quietHoursStart === quietHoursEnd) return false;
  const hour = now.getUTCHours();
  if (quietHoursStart < quietHoursEnd) {
    return hour >= quietHoursStart && hour < quietHoursEnd;
  }
  return hour >= quietHoursStart || hour < quietHoursEnd;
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

/**
 * Collects one digest per user with pending deadlines.
 *
 * Digests are database-first: only users who enabled the daily digest and are
 * outside their quiet hours receive an email, and users without anything due
 * are skipped entirely.
 */
export async function collectDailyDigests(
  db: Database,
  now = new Date(),
): Promise<DigestRecipient[]> {
  const windowEnd = new Date(now.getTime() + DIGEST_WINDOW_HOURS * 3_600_000);

  const repository = createRepository(db);
  const queryWorkspace = (workspaceId: string) => {
    const repo = repository.systemScope(workspaceId, "daily digest");
    return repo
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        workspaceId: notificationPreferences.workspaceId,
        emailDailyDigest: notificationPreferences.emailDailyDigest,
        quietHoursStart: notificationPreferences.quietHoursStart,
        quietHoursEnd: notificationPreferences.quietHoursEnd,
        taskId: tasks.id,
        taskTitle: tasks.title,
        taskDueAt: tasks.dueAt,
        projectName: projects.name,
        statusCategory: workflowStatuses.systemCategory,
      })
      .from(notificationPreferences)
      .innerJoin(users, eq(notificationPreferences.userId, users.id))
      .innerJoin(tasks, eq(tasks.assigneeId, users.id))
      .innerJoin(projects, eq(tasks.projectId, projects.id))
      .innerJoin(
        workflowStatuses,
        eq(tasks.statusId, workflowStatuses.id),
      )
      .where(
        and(
          eq(notificationPreferences.emailDailyDigest, true),
          lt(tasks.dueAt, windowEnd),
          gt(tasks.dueAt, new Date(now.getTime() - 30 * 86_400_000)),
        ),
      );
  };
  const rows: Awaited<ReturnType<typeof queryWorkspace>> = [];
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    rows.push(...(await queryWorkspace(workspaceId)));
  }

  const byRecipient = new Map<string, DigestRecipient>();

  for (const row of rows) {
    if (!row.taskDueAt) continue;
    if (
      row.statusCategory === "approved" ||
      row.statusCategory === "delivered" ||
      row.statusCategory === "archived"
    ) {
      continue;
    }
    if (
      isWithinQuietHours(row.quietHoursStart, row.quietHoursEnd, now)
    ) {
      continue;
    }

    const key = `${row.workspaceId}:${row.userId}`;
    const existing = byRecipient.get(key);
    const overdue = row.taskDueAt.getTime() < now.getTime();
    const line: DigestLine = {
      label: row.projectName,
      title: row.taskTitle,
      dueAt: row.taskDueAt,
      overdue,
    };

    if (existing) {
      existing.lines.push(line);
    } else {
      byRecipient.set(key, {
        userId: row.userId,
        email: row.email,
        name: row.name,
        workspaceId: row.workspaceId,
        workspaceName: row.projectName,
        lines: [line],
      });
    }
  }

  return Array.from(byRecipient.values()).filter((recipient) => recipient.lines.length > 0);
}

export function renderDigestEmail(recipient: DigestRecipient): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Your daily Codec Studio digest — ${recipient.lines.length} deadline${
    recipient.lines.length === 1 ? "" : "s"
  }`;

  const items = recipient.lines
    .map((line) => {
      const due = line.dueAt
        ? line.dueAt.toISOString().slice(0, 10)
        : "no due date";
      const badge = line.overdue ? "Overdue" : "Due";
      return `<li style="margin:0 0 8px;line-height:1.5;color:#d4d4d8;">${escapeHtml(
        line.title,
      )} — ${escapeHtml(line.label)} (${badge} ${escapeHtml(due)})</li>`;
    })
    .join("");

  const html = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8" /></head>',
    '<body style="margin:0;padding:24px;background:#0A0A0A;color:#FAFAFA;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">',
    `<h1 style="margin:0 0 12px;font-size:20px;font-weight:500;">${escapeHtml(subject)}</h1>`,
    `<p style="margin:0 0 16px;color:#a1a1aa;font-size:14px;">Hi ${escapeHtml(
      recipient.name,
    )}, here is what is due in the next ${DIGEST_WINDOW_HOURS} hours.</p>`,
    `<ul style="margin:0;padding-left:18px;">${items}</ul>`,
    '<p style="margin:20px 0 0;color:#71717a;font-size:12px;">Codec Studio · daily deadline digest</p>',
    "</body></html>",
  ].join("");

  const text = [
    `Hi ${recipient.name},`,
    `${recipient.lines.length} deadline${
      recipient.lines.length === 1 ? "" : "s"
    } due in the next ${DIGEST_WINDOW_HOURS} hours:`,
    ...recipient.lines.map(
      (line) =>
        `- ${line.title} (${line.label}) — ${
          line.overdue ? "overdue" : "due"
        } ${line.dueAt?.toISOString().slice(0, 10) ?? ""}`,
    ),
  ].join("\n");

  return { subject, html, text };
}
