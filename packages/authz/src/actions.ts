/**
 * Actions, resources and decisions (ARCHITECTURE §5.4, §5.10).
 *
 * Meanings that the tables leave implicit:
 * - `view` includes reading comments; the projections filter them by audience.
 * - `comment` posts a comment. On a version it is a top-level comment (staff
 *   top-level comments are internal unless the author may `change_audience`,
 *   D9); on a comment it is a reply, which inherits the parent's audience.
 * - `comment_internal` posts an internal-audience comment.
 */

export const ACTIONS = [
  "view",
  "download",
  "comment",
  "comment_internal",
  "resolve",
  "change_audience",
  "set_client_visible",
  "upload",
  "request_review_internal",
  "request_review_client",
  "cancel_request",
  "amend_reviewers",
  "approve",
  "request_changes",
  "deliver",
  "reopen",
  "archive",
  "delete_deliverable",
  "share_link_create",
  "share_link_revoke",
  "payout_settle",
] as const;
export type Action = (typeof ACTIONS)[number];

export const RESOURCE_KINDS = [
  "project",
  "task",
  "deliverable",
  "version",
  "comment",
  "review_request",
  "share_link",
  "payout_request",
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export interface ResourceRef {
  readonly kind: ResourceKind;
  readonly id: string;
}

/** The actions that make sense on each resource; `allowedActions` walks these. */
export const RESOURCE_ACTIONS = {
  project: ["view", "upload", "share_link_create"],
  task: ["view", "deliver", "reopen", "archive"],
  deliverable: [
    "view",
    "upload",
    "deliver",
    "reopen",
    "archive",
    "delete_deliverable",
    "share_link_create",
  ],
  version: [
    "view",
    "download",
    "comment",
    "comment_internal",
    "resolve",
    "set_client_visible",
    "request_review_internal",
    "request_review_client",
    "cancel_request",
    "amend_reviewers",
    "approve",
    "request_changes",
  ],
  comment: ["view", "comment", "resolve", "change_audience"],
  review_request: ["view", "cancel_request", "amend_reviewers"],
  share_link: ["view", "share_link_revoke"],
  payout_request: ["view", "payout_settle"],
} as const satisfies Record<ResourceKind, readonly Action[]>;

export type ResourceAction<K extends ResourceKind> = (typeof RESOURCE_ACTIONS)[K][number];

export const DENY_REASONS = [
  "not_found",
  "not_member",
  "role",
  "state",
  "separation_of_duties",
  "not_assigned_reviewer",
  "visibility",
  "read_only",
  "link_permission",
  "email_unverified",
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];

/**
 * 404 hides that a resource exists from someone who may not see it; 403 tells
 * someone who can see it that they may not act on it.
 */
export const DENY_STATUS = {
  not_found: 404,
  not_member: 404,
  visibility: 404,
  role: 403,
  state: 403,
  separation_of_duties: 403,
  not_assigned_reviewer: 403,
  read_only: 403,
  link_permission: 403,
  email_unverified: 403,
} as const satisfies Record<DenyReason, 403 | 404>;

export type Decision =
  | { readonly allow: true }
  | { readonly allow: false; readonly status: 403 | 404; readonly reason: DenyReason };

export const ALLOW: Decision = Object.freeze({ allow: true });

export function deny(reason: DenyReason): Decision {
  return { allow: false, status: DENY_STATUS[reason], reason };
}

/** Reasons the UI shows as a disabled control with a tooltip; every other denial hides the control. */
export const DISABLED_WITH_TOOLTIP: readonly DenyReason[] = ["state", "read_only"];

/** `_perm` on every resource the API returns (§5.10, exact shape). */
export type Perm<A extends string> = {
  actions: A[];
  denied?: Partial<Record<A, DenyReason>>;
  rowVersion: number;
};
