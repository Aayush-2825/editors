import type { Action } from "../actions.js";

/**
 * §5.7: what still works while a workspace is `read_only` (billing lock).
 * Viewing and playback, downloading originals (decided for A5), exporting a script
 * (data export), revoking share links, and the owner paying (`billing_pay`, `billing_purchase_storage`):
 * an overdue owner must be able to pay. Reading studio, team, payout and billing
 * pages stays allowed, as do notifications (mark read, archive, preferences)
 * one's own view preferences, and removing a member (revoking access). Sign-in, sessions, security settings
 * and data export are not resource actions and are handled by their routes.
 * Every other action is blocked.
 */
export const READ_ONLY_ALLOWED: ReadonlySet<Action> = new Set<Action>([
  "view",
  "download",
  "export",
  "share_link_revoke",
  "billing_pay",
  "billing_purchase_storage",
  "view_members",
  "view_project_files",
  "view_studio",
  "view_team",
  "view_team_workload",
  "view_share_links",
  "view_payouts",
  "view_all_payouts",
  "view_billing",
  "manage_notifications",
  "save_view_preferences",
  "remove_member",
]);
