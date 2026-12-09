import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";

export const CHANNEL_KINDS = ["workspace", "project", "dm"] as const;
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
] as const satisfies readonly NotificationType[];

export type EmailableNotificationType =
  (typeof EMAILABLE_NOTIFICATION_TYPES)[number];

export const isEmailableNotificationType = (
  type: NotificationType,
): type is EmailableNotificationType =>
  (EMAILABLE_NOTIFICATION_TYPES as readonly NotificationType[]).includes(type);

export const CHAT_REACTION_EMOJIS = ["👍", "❤️", "🔥", "🎬", "✅", "👀"] as const;

export const messageAttachmentSchema = z.object({
  kind: z.enum(["project", "video", "link"]),
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(160),
  url: z.string().trim().min(1).max(500),
});
export type MessageAttachment = z.infer<typeof messageAttachmentSchema>;

export const createChannelSchema = z.object({
  kind: z.enum(["workspace", "project"]),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).optional(),
  projectId: z.string().trim().min(1).optional(),
  memberUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
}).superRefine((channel, context) => {
  if (channel.kind === "project" && !channel.projectId) {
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

export const createDmSchema = z.object({
  recipientUserId: z.string().trim().min(1),
});
export type CreateDmInput = z.infer<typeof createDmSchema>;

export const createMessageSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  threadParentId: z.string().trim().min(1).optional(),
  attachments: z.array(messageAttachmentSchema).max(5).optional(),
});
export type CreateMessageInput = z.infer<typeof createMessageSchema>;

export const updateMessageSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

export const toggleReactionSchema = z.object({
  emoji: z.string().trim().min(1).max(16),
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
});
export type ChatServerEvent = z.infer<typeof chatServerEventSchema>;

/** Redis pub/sub channel the API publishes notification events to. */
export const NOTIFICATIONS_CHANNEL = "codec:notifications";

export const notificationServerEventSchema = z.object({
  workspaceId: z.string().trim().min(1),
  userId: z.string().trim().min(1),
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

export const updateNotificationPreferencesSchema = z.object({
  emailApprovals: z.boolean().optional(),
  emailMentions: z.boolean().optional(),
  emailDailyDigest: z.boolean().optional(),
  quietHoursStart: z.number().int().min(0).max(23).nullable().optional(),
  quietHoursEnd: z.number().int().min(0).max(23).nullable().optional(),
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
 * socket for review notifications and approvals, so they are allowed to
 * connect and are still blocked from every chat channel.
 */
export function canConnectToWorkspaceRealtime(
  role: WorkspaceRole | null | undefined,
): boolean {
  return canAccessWorkspaceChat(role) || role === "client_reviewer";
}

export function canAccessChatChannel(input: {
  role: WorkspaceRole | null | undefined;
  isPlatformAdmin?: boolean;
  kind: ChannelKind;
  hasProject?: boolean;
  isProjectMember?: boolean;
  isDmMember?: boolean;
}): boolean {
  if (input.isPlatformAdmin) return true;
  if (!canAccessWorkspaceChat(input.role)) return false;
  if (input.kind === "workspace") return true;
  if (input.kind === "dm") return input.isDmMember === true;
  if (!input.hasProject) return false;
  if (input.role === "agency_owner" || input.role === "project_manager") {
    return true;
  }
  return input.isProjectMember === true;
}

export function canManageChannels(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner" || role === "project_manager";
}

export function canPinMessages(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner" || role === "project_manager";
}

export function canModerateMessage(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin: boolean,
  isAuthor: boolean,
): boolean {
  return (
    isAuthor ||
    isPlatformAdmin ||
    role === "agency_owner" ||
    role === "project_manager"
  );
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
