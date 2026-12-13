import {
  and,
  eq,
  generateId,
  notificationPreferences,
  notifications,
  type Database,
  createRepository,
} from "@repo/db";
import {
  isEmailableNotificationType,
  NOTIFICATIONS_CHANNEL,
  type NotificationType,
} from "@repo/shared";
import type { Redis } from "ioredis";

export interface NotificationInput {
  workspaceId: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  linkUrl?: string | null;
  /**
   * Stable business key. Two notifications sharing a key inside a workspace are
   * the same event and must never be delivered twice (for example a billing
   * webhook replay).
   */
  dedupeKey?: string;
  /** Overrides the automatic email decision. */
  email?: boolean;
  recipientEmail?: string | null;
  recipientName?: string | null;
  /** Base URL used to build the in-app link and the email CTA. */
  appUrl?: string;
}

export interface NotificationService {
  notify(input: NotificationInput): Promise<void>;
  notifyMany(inputs: NotificationInput[]): Promise<void>;
}

export interface NotificationServiceDeps {
  db: Database;
  redis?: Redis;
  /** Enqueues a notification email for asynchronous delivery. */
  enqueueEmail?: (job: {
    to: string;
    recipientName?: string;
    subject: string;
    body: string;
    linkUrl?: string;
    notificationType: NotificationType;
    workspaceId: string;
    userId: string;
  }) => Promise<void>;
}

const DEDUPE_TTL_SECONDS = 60 * 60 * 24 * 7;

const emailPreferenceForType = (
  type: NotificationType,
): "approvals" | "mentions" | "digest" | "always" | null => {
  switch (type) {
    case "approval":
    case "changes_requested":
    case "video_comment":
    case "client_change_request":
    case "task_assigned":
      return "approvals";
    case "mention":
    case "dm":
      return "mentions";
    case "deadline_digest":
      return "digest";
    case "payout":
    case "storage_alert":
    case "payment_overdue":
    case "billing":
      return "always";
    default:
      return null;
  }
};

const isWithinQuietHours = (
  quietHoursStart: number | null,
  quietHoursEnd: number | null,
  now: Date,
): boolean => {
  if (quietHoursStart === null || quietHoursEnd === null) return false;
  if (quietHoursStart === quietHoursEnd) return false;
  const hour = now.getUTCHours();
  const start = quietHoursStart;
  const end = quietHoursEnd;
  if (start < end) {
    return hour >= start && hour < end;
  }
  // Quiet window crossing midnight.
  return hour >= start || hour < end;
};

export function createNotificationService(
  deps: NotificationServiceDeps,
): NotificationService {
  const dedupeKeyFor = (input: NotificationInput) =>
    `codec:notify:dedupe:${input.workspaceId}:${input.userId}:${input.dedupeKey}`;

  const claimDedupeSlot = async (input: NotificationInput): Promise<boolean> => {
    if (!input.dedupeKey || !deps.redis) return true;
    try {
      const result = await deps.redis.set(
        dedupeKeyFor(input),
        "1",
        "EX",
        DEDUPE_TTL_SECONDS,
        "NX",
      );
      return result === "OK";
    } catch {
      // Never block delivery because the dedupe cache is unavailable.
      return true;
    }
  };

  const resolveEmailDecision = async (
    input: NotificationInput,
  ): Promise<{ allowed: boolean; recipientEmail: string | null }> => {
    if (input.email === false) return { allowed: false, recipientEmail: null };
    if (!isEmailableNotificationType(input.type)) {
      return { allowed: false, recipientEmail: null };
    }
    const recipientEmail = input.recipientEmail?.trim();
    if (!recipientEmail) return { allowed: false, recipientEmail: null };

    const repo = createRepository(deps.db).systemScope(
      input.workspaceId,
      "deliver notification",
    );
    const [prefs] = await repo
      .select()
      .from(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.workspaceId, input.workspaceId),
          eq(notificationPreferences.userId, input.userId),
        ),
      )
      .limit(1);

    if (prefs && isWithinQuietHours(prefs.quietHoursStart, prefs.quietHoursEnd, new Date())) {
      return { allowed: false, recipientEmail };
    }

    switch (emailPreferenceForType(input.type)) {
      case "approvals":
        return { allowed: prefs?.emailApprovals !== false, recipientEmail };
      case "mentions":
        return { allowed: prefs?.emailMentions !== false, recipientEmail };
      case "digest":
        return { allowed: prefs?.emailDailyDigest !== false, recipientEmail };
      case "always":
        return { allowed: true, recipientEmail };
      default:
        return { allowed: false, recipientEmail };
    }
  };

  const notify: NotificationService["notify"] = async (input) => {
    if (!(await claimDedupeSlot(input))) return;

    const id = generateId();
    const createdAt = new Date();

    await createRepository(deps.db)
      .systemScope(input.workspaceId, "deliver notification")
      .insert(notifications)
      .values({
      id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      linkUrl: input.linkUrl ?? null,
      createdAt,
    });

    const payload = {
      id,
      type: input.type,
      title: input.title,
      body: input.body,
      linkUrl: input.linkUrl ?? null,
      isRead: false,
      createdAt: createdAt.toISOString(),
    };

    if (deps.redis) {
      try {
        await deps.redis.publish(
          NOTIFICATIONS_CHANNEL,
          JSON.stringify({
            workspaceId: input.workspaceId,
            userId: input.userId,
            notification: payload,
          }),
        );
      } catch {
        // A realtime hiccup must not lose the persisted notification.
      }
    }

    if (!deps.enqueueEmail) return;

    const decision = await resolveEmailDecision(input);
    if (!decision.allowed || !decision.recipientEmail) return;

    try {
      await deps.enqueueEmail({
        to: decision.recipientEmail,
        recipientName: input.recipientName ?? undefined,
        subject: input.title,
        body: input.body,
        linkUrl: input.linkUrl ?? undefined,
        notificationType: input.type,
        workspaceId: input.workspaceId,
        userId: input.userId,
      });
    } catch {
      // Email stays best-effort; the in-app notification is already persisted.
    }
  };

  const notifyMany: NotificationService["notifyMany"] = async (inputs) => {
    for (const input of inputs) {
      await notify(input);
    }
  };

  return { notify, notifyMany };
}
