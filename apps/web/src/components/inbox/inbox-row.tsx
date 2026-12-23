import Link from "next/link";
import {
  AtSignIcon,
  BellIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CreditCardIcon,
  EyeIcon,
  FilmIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  PackageCheckIcon,
  SendIcon,
  SquareCheckIcon,
  type LucideIcon,
} from "lucide-react";
import type { InboxItem, InboxNotificationItem, NotificationType } from "@repo/shared";
import { ActionMenu, MenuItem, Row } from "@/components/ui";
import { flatButtonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { dueText } from "@/lib/hierarchy";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { isPast, since } from "@/lib/since";

const ICON: Record<NotificationType, LucideIcon> = {
  approval: CircleCheckIcon,
  changes_requested: CircleAlertIcon,
  mention: AtSignIcon,
  dm: MessageSquareIcon,
  video_comment: MessageSquareIcon,
  deadline_digest: CalendarClockIcon,
  payout: CreditCardIcon,
  task_assigned: SquareCheckIcon,
  task_updated: SquareCheckIcon,
  client_change_request: CircleAlertIcon,
  storage_alert: CircleAlertIcon,
  payment_overdue: CreditCardIcon,
  billing: CreditCardIcon,
  workspace_update: BellIcon,
  review_requested: EyeIcon,
  review_decided: CircleCheckIcon,
  send_to_client_ready: SendIcon,
  payable_editor_missing: CircleAlertIcon,
  review_closed: EyeIcon,
  no_eligible_reviewers: CircleAlertIcon,
  version_ready: FilmIcon,
  version_failed: CircleAlertIcon,
  project_access_requested: KeyRoundIcon,
  project_access_decided: KeyRoundIcon,
  delivered: PackageCheckIcon,
  raw_assigned: FilmIcon,
};

/** An update that asks for something to be done. */
export const asksForAction = (item: InboxItem): item is InboxNotificationItem =>
  item.kind === "notification" && item.type === "send_to_client_ready" && item.available;

/** The one thing to do about an item that waits. It is done on the video's page, after watching. */
export const actionOf = (item: InboxItem) =>
  item.kind === "review" ? (item._perm.actions.includes("approve") ? "Review" : "Open") : asksForAction(item) ? "Send to client" : "Open";

const isWord = (word: string | null | undefined): word is string => Boolean(word);

export function wordsOf(item: InboxItem): string[] {
  const { actor, project } = item;
  if (item.kind === "review") {
    const due = item.dueAt && `${dueText(item.dueAt)}${isPast(item.dueAt) ? ", overdue" : ""}`;
    return [due, actor && `Asked by ${actor.name}`, project?.name].filter(isWord);
  }
  // Most sentences name the person already.
  const isNamed = actor === null || `${item.title} ${item.body ?? ""}`.includes(actor.name);
  const more = item.groupSize > 1 ? `${item.groupSize} updates` : null;
  return [more, isNamed ? null : actor.name, project?.name, item.body].filter(isWord);
}

export interface InboxRowProps {
  item: InboxItem;
  /** Shows it beside the list, where there is room. Without it the row is a link to what it is about. */
  onSelect?: () => void;
  current: boolean;
  /** A link to it is followed. */
  onOpen: () => void;
  onRead: (read: boolean) => void;
  onDone: () => void;
  /** With the one thing to do about it in place of the menu. */
  waits: boolean;
}

export function InboxRow({ item, onSelect, current, onOpen, onRead, onDone, waits }: InboxRowProps) {
  const isUnread = item.kind === "notification" && !item.isRead;
  const isGone = item.kind === "notification" && !item.available;
  const Icon = item.kind === "review" ? EyeIcon : ICON[item.type];
  const time = `${since(item.createdAt)} ago`;
  const [first, ...others] = wordsOf(item);
  const isLate = item.kind === "review" && item.dueAt !== null && isPast(item.dueAt);
  return (
    <Row
      {...(onSelect || item.linkUrl === null ? { onSelect: onSelect ?? onOpen } : { href: item.linkUrl, onOpen })}
      current={current}
      leading={
        <span className="flex items-center gap-2">
          {/* Its place is kept, so that nothing moves when it goes. */}
          <span className={cn("size-1.5 rounded-full", isUnread && "bg-status-info")} />
          <Icon aria-hidden="true" className="size-4" strokeWidth={ICON_STROKE} />
        </span>
      }
      title={
        <span className="flex min-w-0 flex-col py-2">
          <span className={cn("max-sm:line-clamp-2 max-sm:whitespace-normal sm:truncate", isGone ? "text-fg-muted" : isUnread || waits ? "font-semibold text-fg-strong" : "text-fg-primary")}>
            {isUnread ? <span className="sr-only">Unread: </span> : null}
            {item.title}
          </span>
          <span className={cn("truncate text-caption text-fg-secondary", !first && "sm:hidden")}>
            {/* On a phone the time stands here, so that the title has the width. */}
            <span className="sm:hidden">
              {time}
              {first ? " · " : null}
            </span>
            <span className={cn(isLate && "text-status-urgent-fg")}>{first}</span>
            {others.map((word) => ` · ${word}`)}
          </span>
        </span>
      }
      meta={<span className="text-caption max-sm:hidden">{time}</span>}
      trailing={
        waits && item.linkUrl !== null ? (
          <Link
            href={item.linkUrl}
            onClick={onOpen}
            aria-label={`${actionOf(item)}: ${item.title}`}
            className={flatButtonVariants({ size: "sm", className: "mx-2" })}
          >
            {actionOf(item)}
          </Link>
        ) : item.kind === "notification" ? (
          <ActionMenu title={item.title}>
            <MenuItem onSelect={() => onRead(isUnread)}>{isUnread ? "Mark as read" : "Mark as unread"}</MenuItem>
            <MenuItem onSelect={onDone}>Done</MenuItem>
          </ActionMenu>
        ) : null
      }
    />
  );
}
