import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";
import { COMMENT_MENTIONS_LIMIT } from "./input.js";

export const CHANNEL_KINDS = ["workspace", "project", "dm", "client"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export const NOTIFICATION_TYPES = [
  "approval",
  "changes_requested",
  "mention",
  "dm",
  "video_comment",
  "deadline_digest",
  "payout",
  "task_assigned",
  "task_updated",
  "client_change_request",
  "storage_alert",
  "payment_overdue",
  "billing",
  "workspace_update",
  // A8 (F10): written by the Inbox consumer from outbox events.
  "review_requested",
  "review_decided",
  "send_to_client_ready",
  "payable_editor_missing",
  "review_closed",
  "no_eligible_reviewers",
  "version_ready",
  "version_failed",
  // B2c: asking for, and deciding, access to a project.
  "project_access_requested",
  "project_access_decided",
  // F8: the final files were handed over.
  "delivered",
  // P2-A: raw footage was given to someone.
  "raw_assigned",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * Notification types that may be delivered by email. Everything else stays
 * in-app so that a busy agency is not spammed with low-signal mail.
 */
export const EMAILABLE_NOTIFICATION_TYPES = [
  "approval",
  "changes_requested",
  "mention",
  "dm",
  "video_comment",
  "payout",
  "task_assigned",
  "client_change_request",
  "storage_alert",
  "payment_overdue",
  "billing",
  "review_requested",
  "review_decided",
  "delivered",
] as const satisfies readonly NotificationType[];

export type EmailableNotificationType =
  (typeof EMAILABLE_NOTIFICATION_TYPES)[number];

export const isEmailableNotificationType = (
  type: NotificationType,
): type is EmailableNotificationType =>
  (EMAILABLE_NOTIFICATION_TYPES as readonly NotificationType[]).includes(type);

export type EmailPreferenceKind = "approvals" | "mentions" | "digest" | "always";

/** Which email preference gates a notification type; null when it never goes by email. */
export const emailPreferenceForType = (type: NotificationType): EmailPreferenceKind | null => {
  switch (type) {
    case "approval":
    case "changes_requested":
    case "review_requested":
    case "review_decided":
    case "video_comment":
    case "client_change_request":
    case "task_assigned":
    case "delivered":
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

/** Quiet hours are UTC hours; a window may cross midnight. */
export const isWithinQuietHours = (
  quietHoursStart: number | null,
  quietHoursEnd: number | null,
  now: Date,
): boolean => {
  if (quietHoursStart === null || quietHoursEnd === null) return false;
  if (quietHoursStart === quietHoursEnd) return false;
  const hour = now.getUTCHours();
  if (quietHoursStart < quietHoursEnd) return hour >= quietHoursStart && hour < quietHoursEnd;
  return hour >= quietHoursStart || hour < quietHoursEnd;
};

export interface EmailPreferenceRow {
  readonly emailApprovals: boolean;
  readonly emailMentions: boolean;
  readonly emailDailyDigest: boolean;
  readonly quietHoursStart: number | null;
  readonly quietHoursEnd: number | null;
}

/**
 * The one email policy, shared by the API's direct sends and the worker's
 * email consumer so they cannot drift apart: the type is emailable, the
 * preference for it is on (a missing row means on), and it is not quiet hours,
 * which hold back everything but an overdue payment.
 */
export const emailAllowedByPreferences = (
  type: NotificationType,
  prefs: EmailPreferenceRow | null | undefined,
  now: Date,
): boolean => {
  if (!isEmailableNotificationType(type)) return false;
  // A lock does not wait for the morning, and each of these mails is written only once.
  if (type !== "payment_overdue" && prefs && isWithinQuietHours(prefs.quietHoursStart, prefs.quietHoursEnd, now)) return false;
  switch (emailPreferenceForType(type)) {
    case "approvals":
      return prefs?.emailApprovals !== false;
    case "mentions":
      return prefs?.emailMentions !== false;
    case "digest":
      return prefs?.emailDailyDigest !== false;
    case "always":
      return true;
    default:
      return false;
  }
};

export const MESSAGE_BODY_LENGTH = 4000;
export const CLIENT_MESSAGE_ID_LENGTH = 100;
export const MESSAGE_REFERENCES_LIMIT = 10;
export const CHANNEL_NOTIFY = ["all", "mentions", "none"] as const;
export type ChannelNotify = (typeof CHANNEL_NOTIFY)[number];
export const MESSAGE_REFERENCE_KINDS = ["task", "comment", "project_file", "deliverable", "script", "storyboard_frame"] as const;
export type MessageReferenceKind = (typeof MESSAGE_REFERENCE_KINDS)[number];
/** In a client channel a message may be corrected for this long (client question 6.3). */
export const CLIENT_CHANNEL_EDIT_MS = 15 * 60_000;

export const CHAT_REACTION_EMOJIS = ["👍", "❤️", "🔥", "🎬", "✅", "👀"] as const;

export const messageAttachmentSchema = z.object({
  kind: z.enum(["project", "video", "link"]),
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(160),
  url: z.string().trim().min(1).max(500),
});
export type MessageAttachment = z.infer<typeof messageAttachmentSchema>;

export const createChannelSchema = z.object({
  kind: z.enum(["workspace", "project", "client"]),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).optional(),
  projectId: z.string().trim().min(1).optional(),
  memberUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
}).superRefine((channel, context) => {
  if (channel.kind !== "workspace" && !channel.projectId) {
    context.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "Project channels require a project.",
    });
  }
  if (channel.kind === "workspace" && channel.projectId) {
    context.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "Workspace channels cannot be tied to a project.",
    });
  }
});
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

/** `recipientUserId` is the two-person form; `userIds` takes a group. */
export const createDmSchema = z
  .object({
    recipientUserId: z.string().trim().min(1).max(200).optional(),
    userIds: z.array(z.string().trim().min(1).max(200)).min(1).max(8).optional(),
  })
  .refine((dm) => (dm.recipientUserId === undefined) !== (dm.userIds === undefined), "Name the people once.");
export type CreateDmInput = z.infer<typeof createDmSchema>;

const referenceId = z.string().trim().min(1).max(200);
/** What a message may point at: ids only. */
export const messageReferenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("task"), id: referenceId }),
  z.strictObject({ kind: z.literal("comment"), id: referenceId }),
  z.strictObject({ kind: z.literal("project_file"), id: referenceId }),
  z.strictObject({ kind: z.literal("deliverable"), id: referenceId, versionId: referenceId.optional(), frame: z.number().int().min(0).max(100_000_000).optional() }),
  z.strictObject({ kind: z.literal("script"), id: referenceId, blockId: z.string().min(1).max(120).optional() }),
  z.strictObject({ kind: z.literal("storyboard_frame"), id: referenceId }),
]);
export type MessageReference = z.infer<typeof messageReferenceSchema>;

export const createMessageSchema = z.object({
  body: z.string().trim().min(1).max(MESSAGE_BODY_LENGTH),
  threadParentId: z.string().trim().min(1).max(200).optional(),
  /** The same id sent twice makes one message. */
  clientMessageId: z.string().trim().min(1).max(CLIENT_MESSAGE_ID_LENGTH).optional(),
  /** Who was picked from the candidate list. Absent: names typed as "@Name" are matched, as before. */
  mentions: z.array(z.string().min(1).max(200)).max(COMMENT_MENTIONS_LIMIT).optional(),
  references: z.array(messageReferenceSchema).max(MESSAGE_REFERENCES_LIMIT).optional(),
  /** Gone (Invariant 16): a link or a title from the browser is never shown to others. */
  attachments: z.array(z.unknown()).max(0, "Attach a project file as a reference.").optional(),
});
export type CreateMessageInput = z.infer<typeof createMessageSchema>;

export const updateMessageSchema = z.object({
  body: z.string().trim().min(1).max(MESSAGE_BODY_LENGTH),
});

export const toggleReactionSchema = z.object({
  emoji: z.enum(CHAT_REACTION_EMOJIS),
});

export const pinMessageSchema = z.object({
  pinned: z.boolean(),
});

export const chatChannelEventSchema = z.object({
  channelId: z.string().trim().min(1).max(200),
});

export const chatTypingEventSchema = chatChannelEventSchema.extend({
  isTyping: z.boolean(),
});

/** Redis pub/sub channel the API publishes chat mutations to. */
export const CHAT_EVENTS_CHANNEL = "codec:chat-events";

export const CHAT_SERVER_EVENT_TYPES = [
  "message.created",
  "message.updated",
  "message.deleted",
  "message.reaction",
  "message.pinned",
] as const;
export type ChatServerEventType = (typeof CHAT_SERVER_EVENT_TYPES)[number];

export const chatServerEventSchema = z.object({
  type: z.enum(CHAT_SERVER_EVENT_TYPES),
  workspaceId: z.string().trim().min(1),
  channelId: z.string().trim().min(1),
  messageId: z.string().trim().min(1).optional(),
  threadParentId: z.string().trim().min(1).nullable().optional(),
  /** Canonical state produced by the REST mutation that triggered this event. */
  message: z.record(z.string(), z.unknown()).optional(),
  mutation: z.record(z.string(), z.unknown()).optional(),
  seq: z.number().int().nonnegative().optional(),
});
export type ChatServerEvent = z.infer<typeof chatServerEventSchema>;

/** Redis pub/sub channel the API publishes notification events to. */
export const NOTIFICATIONS_CHANNEL = "codec:notifications";

/**
 * Access changes (§5.8, A8b). The API publishes here after commit and the
 * realtime consumer republishes the durable `member.access_changed` event; every
 * realtime node acts on its own sockets only.
 */
export const REALTIME_ACCESS_CHANNEL = "realtime:access";
export const ACCESS_CHANGES = ["removed", "role_changed", "grant_removed", "assignment_removed"] as const;
export type AccessChange = (typeof ACCESS_CHANGES)[number];
export const accessChangedEventSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  change: z.enum(ACCESS_CHANGES),
  projectIds: z.array(z.string().min(1)),
});
export type AccessChangedEvent = z.infer<typeof accessChangedEventSchema>;

/** On the same channel, about the whole workspace: each node reads what the status is now. */
export const workspaceStatusMessageSchema = z.object({
  workspaceId: z.string().min(1),
  change: z.literal("workspace_status"),
});
export type WorkspaceStatusMessage = z.infer<typeof workspaceStatusMessageSchema>;

export const notificationServerEventSchema = z.object({
  workspaceId: z.string().trim().min(1),
  userId: z.string().trim().min(1),
  /** The chat channel a notice is about, so that it is sent only to one who may still read it. */
  channelId: z.string().trim().min(1).optional(),
  notification: z.object({
    id: z.string().trim().min(1),
    type: z.enum(NOTIFICATION_TYPES),
    title: z.string().trim().min(1),
    body: z.string().trim().min(1),
    linkUrl: z.string().trim().min(1).nullable(),
    isRead: z.boolean(),
    createdAt: z.string().trim().min(1),
  }),
});
export type NotificationServerEvent = z.infer<typeof notificationServerEventSchema>;

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const updateNotificationPreferencesSchema = z.object({
  emailApprovals: z.boolean().optional(),
  emailMentions: z.boolean().optional(),
  emailDailyDigest: z.boolean().optional(),
  quietHoursStart: z.number().int().min(0).max(23).nullable().optional(),
  quietHoursEnd: z.number().int().min(0).max(23).nullable().optional(),
  /** IANA name the daily digest is timed by; null follows the workspace. */
  timeZone: z.string().max(64).refine(isTimeZone, "Unknown time zone.").nullable().optional(),
});
export type UpdateNotificationPreferencesInput = z.infer<
  typeof updateNotificationPreferencesSchema
>;

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export function canAccessWorkspaceChat(role: WorkspaceRole | null | undefined): boolean {
  return (
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "editor" ||
    role === "scriptwriter"
  );
}

/**
 * Roles that may open a realtime connection for a workspace.
 *
 * Chat stays restricted to internal roles, but client reviewers also need the
 * socket for review notifications and their own channel, so they are allowed to
 * connect and are still blocked from every team channel.
 */
export function canConnectToWorkspaceRealtime(
  role: WorkspaceRole | null | undefined,
): boolean {
  return canAccessWorkspaceChat(role) || role === "client_reviewer";
}

/**
 * DM Policy Engine:
 * - client_reviewer never participates in internal DMs.
 * - agency_owner and project_manager can DM any internal member.
 * - editor and scriptwriter cannot cold-DM outside a shared active project unless messaging an owner/PM.
 */
export function canSendDirectMessage(
  senderRole: WorkspaceRole | null | undefined,
  recipientRole: WorkspaceRole | null | undefined,
  shareActiveProject: boolean,
): boolean {
  if (!canAccessWorkspaceChat(senderRole) || !canAccessWorkspaceChat(recipientRole)) {
    return false;
  }
  if (
    senderRole === "agency_owner" ||
    senderRole === "project_manager" ||
    recipientRole === "agency_owner" ||
    recipientRole === "project_manager"
  ) {
    return true;
  }
  return shareActiveProject;
}

/** The API says here what a successful change touched (ARCHITECTURE §6.3); realtime passes it to the team. */
export const WORKSPACE_EVENTS_CHANNEL = "codec:workspace-events";
export const workspaceEventSchema = z.object({
  workspaceId: z.string().min(1),
  /** The projects it touched; none means only owners and project managers are told. */
  projectIds: z.array(z.string().min(1)).max(50),
  resource: z.string().regex(/^[a-z-]{1,40}$/),
});
export type WorkspaceEvent = z.infer<typeof workspaceEventSchema>;
