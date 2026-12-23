/** The Inbox (ARCHITECTURE F10): `GET /inbox`, `/inbox/count`, and what a person does with an item. */
import { z } from "zod";
import { pageQuerySchema } from "./pagination.js";
import { NOTIFICATION_TYPES, type NotificationType } from "./phase5.js";

/** What an item is about, so that access to it can be checked again when it is shown. */
export const INBOX_TARGET_TYPES = [
  "review_request",
  "version",
  "comment",
  "task",
  "project",
  "channel",
  "project_access_request",
  "workspace",
] as const;
export type InboxTargetType = (typeof INBOX_TARGET_TYPES)[number];

/** `needs_review` is read live from the open requests, not from notifications. */
export const INBOX_TABS = ["needs_review", "mentions", "assigned", "updates"] as const;
export type InboxTab = (typeof INBOX_TABS)[number];
export type InboxNotificationTab = Exclude<InboxTab, "needs_review">;

const MENTIONS: readonly NotificationType[] = ["mention", "dm"];
const ASSIGNED: readonly NotificationType[] = ["task_assigned", "raw_assigned"];
export const INBOX_TAB_TYPES: Record<InboxNotificationTab, readonly NotificationType[]> = {
  mentions: MENTIONS,
  assigned: ASSIGNED,
  updates: NOTIFICATION_TYPES.filter((type) => !MENTIONS.includes(type) && !ASSIGNED.includes(type)),
};

export const inboxQuerySchema = pageQuerySchema.extend({ tab: z.enum(INBOX_TABS) });
/** `false` marks it unread again. */
export const readInboxItemSchema = z.strictObject({ read: z.boolean() });

interface InboxItemBase {
  /** A name only, null for the system, a guest or someone who left. */
  actor: { name: string } | null;
  project: { id: string; name: string } | null;
  linkUrl: string | null;
  createdAt: string;
}

/** An open request that waits for the caller's own answer. `id` is the request's. */
export interface InboxReviewItem extends InboxItemBase {
  kind: "review";
  id: string;
  title: string;
  dueAt: string | null;
  /** Of the version, where the caller answers. */
  _perm: { actions: string[] };
}

export interface InboxNotificationItem extends InboxItemBase {
  kind: "notification";
  id: string;
  type: NotificationType;
  /** False once the caller may no longer see what it is about; nothing is named then. */
  available: boolean;
  title: string;
  body: string | null;
  /** This item and those folded into it. */
  groupSize: number;
  isRead: boolean;
  /** Of the target; null when it has no actions of its own. */
  _perm: { actions: string[]; rowVersion?: number } | null;
}

export type InboxItem = InboxReviewItem | InboxNotificationItem;

export interface InboxResponse {
  items: InboxItem[];
  nextCursor: string | null;
}

/** Open requests, and unread items; a group counts once. */
export interface InboxCountResponse {
  counts: Record<InboxTab, number>;
}
