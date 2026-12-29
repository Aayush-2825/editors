/**
 * Actions, resources and decisions (ARCHITECTURE §5.4, §5.10).
 *
 * Meanings that the tables leave implicit:
 * - `view` includes reading comments; the projections filter them by audience.
 * - `comment` posts a comment. On a version it is a top-level comment (staff
 *   top-level comments are internal unless the author may `change_audience`,
 *   D9); on a comment it is a reply, which inherits the parent's audience.
 * - `comment_internal` posts an internal-audience comment; on a task it is the only way to write
 *   one, and nobody changes the audience of a comment on a task (P2-A).
 * - `assign` names or changes a task's assignee, which grants access to the
 *   task; on a project it is naming one on a task created there.
 * - `view_project_files` lists and downloads a project's non-reviewable files; staff only, never a
 *   client or guest (A7b).
 * - `assign_raw` says who raw folders and files belong to (FH §8); on a project it is asking whom
 *   one may name there. It never grants the project.
 * - `send_to_client` shows a version to the client and asks for their review in one step; it is
 *   checked together with the actions it stands for (B6-PLAN §3.4).
 * - `manage_upload` finishes or aborts an upload someone else started. Whoever
 *   started it needs only `upload`.
 * - `set_payable_editor` changes who a deliverable's D6 earning goes to (A8).
 * - `create_storyboard` is asked on a project.
 * - `publish_version` fixes what is written now as a version others can be shown (SCRIPTS-V2 §3).
 * - `convert` makes a project and its tasks out of a script. `export` takes the text out as a file.
 * - `create_script` and `manage_templates` are asked on the workspace; `write_script`,
 *   `comment_script` and `approve_script` go when their last caller does.
 */

export const ACTIONS = [
  "view",
  "download",
  "comment",
  "comment_internal",
  "comment_client",
  "resolve",
  "change_audience",
  "set_client_visible",
  "upload",
  "request_review_internal",
  "request_review_client",
  "send_to_client",
  "cancel_request",
  "amend_reviewers",
  "approve",
  "request_changes",
  "deliver",
  "reopen",
  "archive",
  "unarchive",
  "delete_deliverable",
  "set_payable_editor",
  "share_link_create",
  "share_link_revoke",
  "payout_settle",
  "payout_reject",
  "billing_pay",
  "billing_purchase_storage",
  // Editing and removing content.
  "update",
  "delete",
  "delete_version",
  "restore",
  "set_download_access",
  "upload_client_visible",
  "manage_upload",
  // Inside a project.
  "view_members",
  "view_project_files",
  "manage_access",
  "assign",
  "create_folder",
  "delete_folder",
  "create_task",
  "create_closed_task",
  "assign_raw",
  // Members.
  "update_member",
  "remove_member",
  // The workspace.
  "view_studio",
  "manage_projects",
  "claim_project",
  "request_project_access",
  "view_team",
  "manage_team",
  "grant_privileged_role",
  "view_team_workload",
  "view_share_links",
  "view_payouts",
  "view_all_payouts",
  "manage_payouts",
  "request_payout",
  "view_billing",
  "manage_notifications",
  /** How a person likes to see their lists: their own, and nothing of the workspace. */
  "save_view_preferences",
  "save_dashboard",
  "manage_library",
  "manage_guides",
  // Chat (CONVERSATIONS-PLAN §3B). Making a channel or a direct message is `manage_channels` and `send_message`.
  "post",
  "manage_channel",
  "edit_message",
  "delete_message",
  "react",
  "pin_message",
  // Chat and scripts (parity).
  "send_message",
  "manage_channels",
  "moderate_messages",
  "comment_script",
  "write_script",
  "approve_script",
  // Scripts (SCRIPTS-V2 §3).
  "create_script",
  "manage_templates",
  "publish_version",
  "convert",
  "export",
  // Storyboards (STORYBOARDS-PLAN §3).
  "create_storyboard",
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
  "member",
  "project_container",
  "raw_folder",
  "project_file",
  "deleted_item",
  "script",
  "script_version",
  "storyboard",
  "storyboard_version",
  "canvas",
  "canvas_publication",
  "channel",
  "message",
  "own_view",
  "workspace",
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export interface ResourceRef {
  readonly kind: ResourceKind;
  readonly id: string;
}

/** The actions that make sense on each resource; `allowedActions` walks these. */
export const RESOURCE_ACTIONS = {
  project: [
    "view",
    "upload",
    "upload_client_visible",
    "share_link_create",
    "update",
    "delete",
    "view_members",
    "view_project_files",
    "manage_access",
    "create_folder",
    "delete_folder",
    "create_task",
    "create_closed_task",
    "assign",
    "assign_raw",
    "create_storyboard",
  ],
  task: ["view", "comment_internal", "update", "delete", "deliver", "reopen", "archive", "assign"],
  deliverable: [
    "view",
    "upload",
    "upload_client_visible",
    "manage_upload",
    "update",
    "deliver",
    "reopen",
    "archive",
    "unarchive",
    "delete_deliverable",
    "set_payable_editor",
    "share_link_create",
  ],
  version: [
    "view",
    "download",
    "comment",
    "comment_internal",
    "comment_client",
    "resolve",
    "set_client_visible",
    "request_review_internal",
    "request_review_client",
    "send_to_client",
    "cancel_request",
    "amend_reviewers",
    "approve",
    "request_changes",
    "set_download_access",
    "delete_version",
  ],
  comment: ["view", "comment", "resolve", "change_audience"],
  review_request: ["view", "cancel_request", "amend_reviewers"],
  share_link: ["view", "share_link_revoke"],
  payout_request: ["view", "payout_settle", "payout_reject"],
  /** A workspace member (`id` is `workspace_members.id`). */
  member: ["update_member", "remove_member"],
  /** A folder of Tree A. It grants nothing; creating one is `manage_projects`. */
  project_container: ["view", "update", "delete"],
  /** A folder of Tree B. `create_folder` and `upload` put something into it. */
  raw_folder: ["view", "create_folder", "upload", "update", "delete", "assign_raw"],
  project_file: ["view", "download", "update", "delete", "assign_raw"],
  /**
   * Something soft-deleted and still in its 30 days (`id` is `<kind>:<id>`). A
   * kind of its own: every other action treats a deleted row as gone, and no
   * `_perm` of a live row speaks of restoring.
   */
  deleted_item: ["restore"],
  /** The live script. The team's alone: a client or guest is shown a version of it. */
  script: [
    "view",
    "update",
    "publish_version",
    "comment_internal",
    "convert",
    "manage_access",
    "export",
    "share_link_create",
    "archive",
    "unarchive",
    "delete",
  ],
  /** A version of a script. One that was never published is history: it can only be viewed. */
  script_version: [
    "view",
    "download",
    "comment",
    "comment_internal",
    "comment_client",
    "resolve",
    "set_client_visible",
    "set_download_access",
    "request_review_internal",
    "request_review_client",
    "cancel_request",
    "amend_reviewers",
    "approve",
    "request_changes",
  ],
  /** The live board. The team's alone, like a script. */
  storyboard: [
    "view",
    "update",
    "publish_version",
    "comment_internal",
    "export",
    "share_link_create",
    "archive",
    "unarchive",
    "delete",
  ],
  storyboard_version: [
    "view",
    "download",
    "comment",
    "comment_internal",
    "comment_client",
    "resolve",
    "set_client_visible",
    "set_download_access",
    "request_review_internal",
    "request_review_client",
    "cancel_request",
    "amend_reviewers",
    "approve",
    "request_changes",
  ],
  /** The live board of a project (`id` is the project's: there is one a project, or none yet). */
  canvas: ["view", "update", "publish_version", "comment_internal", "share_link_create"],
  /** What was published of it: all a client or guest is shown. */
  canvas_publication: ["view", "comment", "comment_internal", "comment_client", "resolve"],
  /** A chat channel. A direct message is its members' alone, managers included. */
  channel: ["view", "post", "manage_channel", "archive"],
  message: ["view", "edit_message", "delete_message", "react", "pin_message"],
  /**
   * The caller's own saved view of the lists (`id` is the workspace id). A kind
   * of its own, so that no `_perm` of the workspace grows by it.
   */
  own_view: ["save_view_preferences"],
  /**
   * The workspace itself (`id` is the workspace id): what a role may do that no
   * single row decides. `view` is any member or client.
   */
  workspace: [
    "view",
    "view_studio",
    "manage_projects",
    "claim_project",
    "request_project_access",
    "view_team",
    "manage_team",
    "grant_privileged_role",
    "view_team_workload",
    "view_share_links",
    "view_payouts",
    "view_all_payouts",
    "manage_payouts",
    "request_payout",
    "view_billing",
    "billing_pay",
    "billing_purchase_storage",
    "manage_notifications",
    "save_dashboard",
    "manage_library",
    "manage_guides",
    "send_message",
    "manage_channels",
    "moderate_messages",
    "comment_script",
    "write_script",
    "approve_script",
    "create_script",
    "manage_templates",
  ],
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

/**
 * Domain error codes a `state` denial can carry. `INVALID_TRANSITION` is the
 * §4 code for a command the transition table does not allow from this state;
 * `DELIVERABLE_DELIVERED` is D7's refusal of uploads to a delivered
 * deliverable (thrown by the upload command from A7). `LEDGER_ENTRIES_EXIST`
 * refuses deleting what a permanent ledger row points at (Invariant 14, A8);
 * `SCRIPT_HAS_REVIEW_HISTORY` refuses deleting a script that was reviewed,
 * `HAS_REVIEW_HISTORY` a board. `CHANNEL_COMPANY_CHANGED` refuses writing into the client
 * channel of a company the project has since left, `COMMENT_COMPANY_CHANGED` into its thread.
 */
export const STATE_DENY_CODES = [
  "INVALID_TRANSITION",
  "DELIVERABLE_DELIVERED",
  "REQUEST_CLOSED",
  "ALREADY_DECIDED",
  "LEDGER_ENTRIES_EXIST",
  "SCRIPT_HAS_REVIEW_HISTORY",
  "HAS_REVIEW_HISTORY",
  "CHANNEL_COMPANY_CHANGED",
  "COMMENT_COMPANY_CHANGED",
] as const;
export type StateDenyCode = (typeof STATE_DENY_CODES)[number];

export type Denial = {
  readonly allow: false;
  readonly status: 403 | 404;
  readonly reason: DenyReason;
  /** Only on `state` denials that have a domain error code; the HTTP answer is then 409. */
  readonly code?: StateDenyCode;
};

export type Decision = { readonly allow: true } | Denial;

export const ALLOW: Decision = Object.freeze({ allow: true });

export function deny(reason: DenyReason): Denial;
export function deny(reason: "state", code: StateDenyCode | undefined): Denial;
export function deny(reason: DenyReason, code?: StateDenyCode): Denial {
  return code === undefined
    ? { allow: false, status: DENY_STATUS[reason], reason }
    : { allow: false, status: DENY_STATUS[reason], reason, code };
}

/**
 * The HTTP answer for a denial (§5.4 error mapping): a `state` denial with a
 * domain code answers `409` with that code; every other denial answers its
 * `status` (404 or 403) with `NOT_FOUND` or `FORBIDDEN`. The `reason` goes in
 * the body either way. `_perm` still shows a `state` denial as disabled.
 */
export function httpDenial(denial: Denial): {
  readonly status: 403 | 404 | 409;
  readonly code: string;
  readonly reason: DenyReason;
} {
  if (denial.reason === "state" && denial.code !== undefined) {
    return { status: 409, code: denial.code, reason: denial.reason };
  }
  return {
    status: denial.status,
    code: denial.status === 404 ? "NOT_FOUND" : "FORBIDDEN",
    reason: denial.reason,
  };
}

/** Reasons the UI shows as a disabled control with a tooltip; every other denial hides the control. */
export const DISABLED_WITH_TOOLTIP: readonly DenyReason[] = ["state", "read_only"];

/** `_perm` on every resource the API returns (§5.10, exact shape). */
export type Perm<A extends string> = {
  actions: A[];
  denied?: Partial<Record<A, DenyReason>>;
  /** Absent on resources with no `row_version` column (projects, comments). */
  rowVersion?: number;
};
