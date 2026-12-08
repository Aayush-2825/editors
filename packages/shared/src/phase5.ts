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
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const createChannelSchema = z.object({
  kind: z.enum(CHANNEL_KINDS),
  name: z.string().trim().min(1).max(80),
  projectId: z.string().trim().min(1).optional(),
  memberUserIds: z.array(z.string().trim().min(1)).max(50).optional(),
});
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const createDmSchema = z.object({
  recipientUserId: z.string().trim().min(1),
});
export type CreateDmInput = z.infer<typeof createDmSchema>;

export const createMessageSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  threadParentId: z.string().trim().min(1).optional(),
});
export type CreateMessageInput = z.infer<typeof createMessageSchema>;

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
