import type { Action } from "../actions.js";

/**
 * §5.7: what still works while a workspace is `read_only` (billing lock).
 * Viewing and playback, downloading originals (decided for A5), and revoking
 * share links. Sign-in, sessions, security settings, notifications, billing
 * and data export are not resource actions and are handled by their routes.
 * Every other action is blocked.
 */
export const READ_ONLY_ALLOWED: ReadonlySet<Action> = new Set<Action>([
  "view",
  "download",
  "share_link_revoke",
]);
