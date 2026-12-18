import { defineMachine } from "../machine.js";

/** §4.4 */
export const NOTIFICATION_STATUSES = ["unread", "read", "archived"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const NOTIFICATION_COMMANDS = ["mark_read", "mark_unread", "archive"] as const;
export type NotificationCommand = (typeof NOTIFICATION_COMMANDS)[number];

/** §5.7: all notification commands stay available in a read-only workspace. */
export const notificationMachine = defineMachine<NotificationStatus, NotificationCommand>({
  name: "notification",
  states: NOTIFICATION_STATUSES,
  commands: NOTIFICATION_COMMANDS,
  initial: "unread",
  terminal: ["archived"],
  transitions: [
    {
      from: "unread",
      to: "read",
      command: "mark_read",
      actors: ["recipient"],
      allowedWhenReadOnly: true,
    },
    {
      from: "read",
      to: "unread",
      command: "mark_unread",
      actors: ["recipient"],
      allowedWhenReadOnly: true,
    },
    {
      from: ["unread", "read"],
      to: "archived",
      command: "archive",
      actors: ["recipient"],
      allowedWhenReadOnly: true,
    },
  ],
});
