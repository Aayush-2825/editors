/**
 * The permission contract as data: ARCHITECTURE §5.5 (separation of duties),
 * §5.6 (review matrix), §5.7 (read-only), D9, D10, D13, D17, and the A5
 * decisions (Q1 project scope, Q4 statuses, Q5 download in read-only, Q8
 * downloads, Q9 owner amends reviewers) and the A5.1 review answers (Q2
 * clients decide and read requests only at the client stage, Q5 task-scoped
 * access).
 *
 * This file restates the contract in table form, independently of
 * `src/rules`. `matrix.test.ts` builds every state below, asks `authorize`,
 * and compares. When the two disagree, one of them is wrong: fix the code,
 * or fix the table only when ARCHITECTURE.md says so.
 *
 * Precedence of reasons (same for every action):
 *   not_found → visibility / not_member → read_only (suspended)
 *   → role / link_permission → email_unverified → separation_of_duties
 *   → not_assigned_reviewer → state → read_only (read-only lock; outranks state).
 */
import type { DenyReason } from "../../src/actions.js";

export const PROFILES = ["owner", "pm", "editor", "scriptwriter", "client", "guest"] as const;
export type Profile = (typeof PROFILES)[number];

const MANAGERS: readonly Profile[] = ["owner", "pm"];
const STAFF: readonly Profile[] = ["owner", "pm", "editor", "scriptwriter"];
const EVERYONE: readonly Profile[] = PROFILES;

/** §5.7 allowlist, as actions (plus Q5: downloading originals). */
export const READ_ONLY_ALLOWLIST = [
  "view",
  "download",
  // Taking one's own words out (§5.7, data export).
  "export",
  "share_link_revoke",
  "view_members",
  "view_project_files",
  "view_studio",
  "view_team",
  "view_team_workload",
  "view_share_links",
  "view_payouts",
  "view_all_payouts",
  "view_billing",
  "billing_pay",
  "billing_purchase_storage",
  "manage_notifications",
  "save_view_preferences",
  "remove_member",
] as const;

/* ------------------------------------------------------------------ */
/* Versions                                                            */
/* ------------------------------------------------------------------ */

/** Consistent version situations (§4.1): a request is open only while `in_review`. */
export const VERSION_SITUATIONS = [
  { processing: "uploading", review: "draft", request: null },
  { processing: "processing", review: "draft", request: null },
  { processing: "ready", review: "draft", request: null },
  { processing: "ready", review: "in_review", request: "internal" },
  { processing: "ready", review: "in_review", request: "client" },
  { processing: "ready", review: "internal_approved", request: null },
  { processing: "ready", review: "changes_requested", request: null },
  { processing: "ready", review: "approved", request: null },
  { processing: "ready", review: "superseded", request: null },
] as const;

export type SeatState = "none" | "pending" | "ineligible" | "approved";

export interface VersionState {
  readonly processing: "uploading" | "processing" | "ready";
  readonly review: "draft" | "in_review" | "internal_approved" | "changes_requested" | "approved" | "superseded";
  /** Stage of the open request, if any. */
  readonly request: "internal" | "client" | null;
  readonly clientVisible: boolean;
  readonly clientDownload: boolean;
  /** The actor's seat on the open request. */
  readonly seat: SeatState;
  /** The actor uploaded the version / requested the review / is the task assignee. */
  readonly uploader: boolean;
  readonly requester: boolean;
  readonly assignee: boolean;
  readonly workspace: "active" | "past_due" | "read_only" | "suspended";
  readonly requireInternalReview: boolean;
  readonly link: {
    readonly mode: "review" | "presentation";
    readonly canComment: boolean;
    readonly canApprove: boolean;
    readonly canDownload: boolean;
  };
  readonly verified: boolean;
}

type Rule = {
  /** Profiles that may, before state. */
  readonly who: readonly Profile[];
  /** Extra profiles allowed only when the predicate holds (else `role`). */
  readonly when?: Partial<Record<Profile, (s: VersionState) => boolean>>;
  /** A guest also needs this link permission (else `link_permission`). */
  readonly link?: (s: VersionState) => boolean;
  /** A client also needs this (else `role`). */
  readonly client?: (s: VersionState) => boolean;
  /** The action needs an open request (else `not_found`, first). */
  readonly needsRequest?: boolean;
  /** Resource state (else `state`). */
  readonly state?: (s: VersionState) => boolean;
};

const ready = (s: VersionState) => s.processing === "ready";
const opensInternal = (s: VersionState) => s.request === null && ready(s) && s.review === "draft";
const opensClient = (s: VersionState) =>
  s.request === null &&
  ready(s) &&
  (s.review === "internal_approved" || (s.review === "draft" && !s.requireInternalReview));

/** §5.6 for a version, with §4.1/§4.2 state. */
export const VERSION_RULES = {
  view: { who: EVERYONE },
  download: {
    who: EVERYONE,
    client: (s) => s.clientDownload,
    link: (s) => s.link.canDownload && s.clientDownload,
    state: (s) => s.processing !== "uploading",
  },
  comment: { who: EVERYONE, link: (s) => s.link.mode === "review" && s.link.canComment },
  comment_internal: { who: STAFF },
  comment_client: {
    who: [...MANAGERS, "client", "guest"],
    link: (s) => s.link.mode === "review" && s.link.canComment,
  },
  resolve: { who: ["owner", "pm", "editor"] },
  set_client_visible: { who: MANAGERS, state: ready },
  set_download_access: { who: MANAGERS },
  request_review_internal: {
    who: MANAGERS,
    when: { editor: (s) => s.uploader || s.assignee },
    state: opensInternal,
  },
  request_review_client: { who: MANAGERS, state: opensClient },
  send_to_client: { who: MANAGERS, state: opensClient },
  cancel_request: {
    who: MANAGERS,
    when: { editor: (s) => s.requester, scriptwriter: (s) => s.requester, client: (s) => s.requester },
    needsRequest: true,
  },
  amend_reviewers: {
    who: MANAGERS,
    when: { editor: (s) => s.requester, scriptwriter: (s) => s.requester, client: (s) => s.requester },
    needsRequest: true,
  },
} as const satisfies Record<string, Rule>;

export type VersionAction = keyof typeof VERSION_RULES | "approve" | "request_changes";

export type Expected = true | DenyReason;

/** The expected decision for a version action. */
export function expectedVersion(profile: Profile, action: VersionAction, s: VersionState): Expected {
  // Visibility: clients and guests see client-visible versions only (Invariant 13).
  if ((profile === "client" || profile === "guest") && !s.clientVisible) return "visibility";
  if (s.workspace === "suspended") return "read_only";

  const verdict =
    action === "approve" || action === "request_changes"
      ? expectedDecide(profile, s)
      : expectedRule(VERSION_RULES[action], profile, s);
  return readOnly(action, s.workspace, verdict);
}

function expectedRule(rule: Rule, profile: Profile, s: VersionState): Expected {
  if (rule.needsRequest && s.request === null) return "not_found";
  const conditional = rule.when?.[profile];
  if (!rule.who.includes(profile) && !(conditional && conditional(s))) return "role";
  if (profile === "client" && rule.client && !rule.client(s)) return "role";
  if (profile === "guest" && rule.link && !rule.link(s)) return "link_permission";
  if (rule.state && !rule.state(s)) return "state";
  return true;
}

/** §5.5 #1–#3, §5.6 "Decide", D10. */
function expectedDecide(profile: Profile, s: VersionState): Expected {
  if (s.request === null) return "not_found";
  if (profile === "editor" || profile === "scriptwriter") return "role";
  if (profile === "guest") {
    if (s.link.mode !== "review" || !s.link.canApprove) return "link_permission";
    // Ahead of the seat (B6-PLAN §3): an address that was only typed learns nothing about seats.
    if (!s.verified) return "email_unverified";
  } else if (s.uploader) {
    return "separation_of_duties";
  }
  // Clients and guests decide only at the client stage (D10, A5.1 Q2).
  if ((profile === "client" || profile === "guest") && s.request !== "client") return "not_assigned_reviewer";
  if (s.seat === "none" || s.seat === "ineligible") return "not_assigned_reviewer";
  if (s.seat !== "pending") return "state";
  return true;
}

function readOnly(action: string, workspace: VersionState["workspace"], verdict: Expected): Expected {
  const locked = workspace === "read_only" && !(READ_ONLY_ALLOWLIST as readonly string[]).includes(action);
  if (!locked) return verdict;
  return verdict === true || verdict === "state" ? "read_only" : verdict;
}

/* ------------------------------------------------------------------ */
/* Comments (D9, §5.6 "Resolve", "Comment")                            */
/* ------------------------------------------------------------------ */

export interface CommentState {
  readonly audience: "internal" | "client";
  readonly deleted: boolean;
  /** The actor wrote it. */
  readonly own: boolean;
  readonly workspace: VersionState["workspace"];
  readonly link: VersionState["link"];
}

export const COMMENT_RULES = {
  view: { who: EVERYONE },
  // A reply inherits the parent's audience; clients and guests never see internal threads.
  comment: { who: EVERYONE, link: (s: CommentState) => s.link.mode === "review" && s.link.canComment, live: true },
  resolve: { who: ["owner", "pm", "editor"], own: ["client"], live: true },
  change_audience: { who: MANAGERS, live: true },
} as const;

export function expectedComment(profile: Profile, action: keyof typeof COMMENT_RULES, s: CommentState): Expected {
  if ((profile === "client" || profile === "guest") && s.audience === "internal") return "visibility";
  if (s.workspace === "suspended") return "read_only";
  const rule: {
    who: readonly Profile[];
    own?: readonly Profile[];
    link?: (s: CommentState) => boolean;
    live?: boolean;
  } = COMMENT_RULES[action];
  let verdict: Expected = true;
  if (!rule.who.includes(profile) && !(rule.own?.includes(profile) && s.own)) verdict = "role";
  else if (profile === "guest" && rule.link && !rule.link(s)) verdict = "link_permission";
  else if (rule.live && s.deleted) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Deliverables (§5.5 #4, D7, F8)                                     */
/* ------------------------------------------------------------------ */

export interface DeliverableState {
  readonly status: "draft" | "in_review" | "approved";
  readonly delivered: boolean;
  readonly archived: boolean;
  /** The actor created it. */
  readonly own: boolean;
  /** A review request or ledger row points at it. */
  readonly history: boolean;
  readonly clientVisible: boolean;
  readonly workspace: VersionState["workspace"];
}

export const DELIVERABLE_RULES = {
  view: { who: EVERYONE },
  upload: { who: STAFF, state: (s: DeliverableState) => !s.delivered && !s.archived },
  deliver: { who: MANAGERS, state: (s: DeliverableState) => s.status === "approved" && !s.delivered && !s.archived },
  reopen: { who: MANAGERS, state: (s: DeliverableState) => s.delivered },
  archive: { who: MANAGERS, state: (s: DeliverableState) => !s.archived },
  unarchive: { who: MANAGERS, state: (s: DeliverableState) => s.archived },
  update: { who: STAFF, state: (s: DeliverableState) => !s.archived },
  upload_client_visible: { who: MANAGERS },
  manage_upload: { who: MANAGERS },
  delete_deliverable: {
    who: MANAGERS,
    own: ["editor", "scriptwriter"],
    state: (s: DeliverableState) => s.status !== "approved" && !s.delivered && !s.history,
  },
  share_link_create: { who: MANAGERS },
  set_payable_editor: { who: MANAGERS },
} as const;

export function expectedDeliverable(
  profile: Profile,
  action: keyof typeof DELIVERABLE_RULES,
  s: DeliverableState,
): Expected {
  // Archived work is off the table outside the studio (B6 Q4).
  if ((profile === "client" || profile === "guest") && (!s.clientVisible || s.archived)) return "visibility";
  if (s.workspace === "suspended") return "read_only";
  const rule: {
    who: readonly Profile[];
    own?: readonly Profile[];
    state?: (s: DeliverableState) => boolean;
  } = DELIVERABLE_RULES[action];
  let verdict: Expected = true;
  if (!rule.who.includes(profile) && !(rule.own?.includes(profile) && s.own)) verdict = "role";
  else if (rule.state && !rule.state(s)) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Tasks (§4.3: user rows only)                                        */
/* ------------------------------------------------------------------ */

export const TASK_CATEGORIES = [
  "backlog",
  "in_progress",
  "in_review",
  "changes_requested",
  "approved",
  "delivered",
  "archived",
] as const;
export type TaskCategoryValue = (typeof TASK_CATEGORIES)[number];

/** §4.3: PM/owner deliver (approved), reopen (delivered), archive (any but archived). */
export const TASK_RULES = {
  view: { who: STAFF, from: TASK_CATEGORIES },
  update: { who: STAFF, from: TASK_CATEGORIES },
  deliver: { who: MANAGERS, from: ["approved"] },
  reopen: { who: MANAGERS, from: ["delivered"] },
  archive: {
    who: MANAGERS,
    from: ["backlog", "in_progress", "in_review", "changes_requested", "approved", "delivered"],
  },
} as const;

export function expectedTask(
  profile: Profile,
  action: keyof typeof TASK_RULES,
  category: TaskCategoryValue,
  workspace: VersionState["workspace"],
): Expected {
  // Clients and guests do not see tasks.
  if (profile === "client" || profile === "guest") return "visibility";
  if (workspace === "suspended") return "read_only";
  const rule: { who: readonly Profile[]; from: readonly TaskCategoryValue[] } = TASK_RULES[action];
  let verdict: Expected = true;
  if (!rule.who.includes(profile)) verdict = "role";
  else if (!rule.from.includes(category)) verdict = "state";
  return readOnly(action, workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Share links and payouts                                             */
/* ------------------------------------------------------------------ */

export function expectedShareLink(
  profile: Profile,
  action: "view" | "share_link_revoke",
  status: "active" | "revoked" | "expired",
  workspace: VersionState["workspace"],
): Expected {
  if (profile === "client") return "visibility";
  // A guest sees only its own, active link; the fixture link is the guest's.
  if (profile === "guest" && status !== "active") return "not_found";
  if (workspace === "suspended") return "read_only";
  let verdict: Expected = true;
  if (action === "share_link_revoke") {
    if (!MANAGERS.includes(profile)) verdict = "role";
    else if (status !== "active") verdict = "state";
  }
  return readOnly(action, workspace, verdict);
}

export interface PayoutState {
  readonly status: "pending" | "approved" | "paid" | "rejected" | "cancelled";
  /** The actor is the payee. */
  readonly self: boolean;
  readonly owners: 1 | 2;
  readonly workspace: VersionState["workspace"];
}

/** Owners and PMs see every payout, an editor only their own (`canViewPayouts`); D13 for settling. */
export function expectedPayout(
  profile: Profile,
  action: "view" | "payout_settle" | "payout_reject",
  s: PayoutState,
): Expected {
  const sees =
    profile === "owner" || profile === "pm" || (profile === "editor" && s.self);
  if (!sees) return "visibility";
  if (s.workspace === "suspended") return "read_only";
  let verdict: Expected = true;
  if (action === "payout_settle") {
    if (profile !== "owner") verdict = "role";
    else if (s.status !== "pending" && s.status !== "approved") verdict = "state";
    else if (s.self && s.owners > 1) verdict = "separation_of_duties";
  }
  if (action === "payout_reject") {
    if (profile !== "owner") verdict = "role";
    else if (s.status !== "pending") verdict = "state";
  }
  return readOnly(action, s.workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Review requests (§4.2; A5.1 Q2: clients see client-stage only)      */
/* ------------------------------------------------------------------ */

export interface RequestState {
  readonly stage: "internal" | "client";
  readonly status: "open" | "approved" | "changes_requested" | "cancelled" | "superseded" | "expired";
  /** The actor requested it. */
  readonly requester: boolean;
  readonly workspace: VersionState["workspace"];
}

/* ------------------------------------------------------------------ */
/* Comments on a task (HUB-PLAN §2.5, MASTER P2-A): the team only       */
/* ------------------------------------------------------------------ */

export interface TaskCommentState {
  readonly deleted: boolean;
  readonly workspace: VersionState["workspace"];
  /** How an editor or scriptwriter reaches the task; the others are not asked. */
  readonly access: "project" | "task" | "none";
}

/** On the task: `comment_internal` writes one. On the comment: the rest. Nobody changes its audience. */
export const TASK_COMMENT_RULES = {
  comment_internal: { who: STAFF },
  view: { who: STAFF },
  comment: { who: STAFF, live: true },
  resolve: { who: ["owner", "pm", "editor"], live: true },
  change_audience: { who: [] },
} as const;

export function expectedTaskComment(
  profile: Profile,
  action: keyof typeof TASK_COMMENT_RULES,
  s: TaskCommentState,
): Expected {
  if (profile === "client" || profile === "guest") return "visibility";
  if (!MANAGERS.includes(profile) && s.access === "none") return "not_member";
  if (s.workspace === "suspended") return "read_only";
  const rule: { who: readonly Profile[]; live?: boolean } = TASK_COMMENT_RULES[action];
  let verdict: Expected = true;
  if (!rule.who.includes(profile)) verdict = "role";
  else if (rule.live && s.deleted) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

export function expectedRequest(
  profile: Profile,
  action: "view" | "cancel_request" | "amend_reviewers",
  s: RequestState,
): Expected {
  if ((profile === "client" || profile === "guest") && s.stage !== "client") return "visibility";
  if (s.workspace === "suspended") return "read_only";
  let verdict: Expected = true;
  if (action !== "view") {
    if (!MANAGERS.includes(profile) && !s.requester) verdict = "role";
    else if (s.status !== "open") verdict = "state";
  }
  return readOnly(action, s.workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Task-scoped access (A5.1 Q5)                                        */
/* ------------------------------------------------------------------ */

/**
 * An editor or scriptwriter, on deliverable d-3 under task t-2 in project p-1.
 * `ownTask`: t-2 is assigned to the actor; otherwise the actor holds t-1 (task A, same project).
 * `projectMember`: the actor has a `project_member_assignments` row for p-1.
 */
export interface TaskScopeState {
  readonly ownTask: boolean;
  readonly projectMember: boolean;
}

export const TASK_SCOPE_CASES = [
  { kind: "project", id: "p-1", action: "view" },
  { kind: "project", id: "p-1", action: "upload" },
  { kind: "task", id: "t-2", action: "view" },
  { kind: "deliverable", id: "d-3", action: "view" },
  { kind: "deliverable", id: "d-3", action: "upload" },
  { kind: "version", id: "v-3", action: "view" },
  { kind: "version", id: "v-3", action: "comment" },
  { kind: "version", id: "v-3", action: "request_review_internal" },
] as const;

export function expectedTaskScoped(
  profile: "editor" | "scriptwriter",
  c: (typeof TASK_SCOPE_CASES)[number],
  s: TaskScopeState,
): Expected {
  // Both tasks are in p-1, so the actor always sees the project itself through
  // their task; a new deliverable there still needs project membership.
  if (c.kind === "project") return c.action === "upload" && !s.projectMember ? "role" : true;
  // Task B (t-2), its deliverables and versions need t-2 or project membership.
  if (!s.projectMember && !s.ownTask) return "not_member";
  if (c.action === "request_review_internal") {
    // v-3 was uploaded by someone else; an editor may still request it as the task's assignee.
    return profile === "editor" && s.ownTask ? true : "role";
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Task and version removal (A5.3b)                                    */
/* ------------------------------------------------------------------ */

/** Editors and scriptwriters cannot remove a task that is closed. */
export function expectedTaskDelete(
  profile: Profile,
  category: TaskCategoryValue,
  workspace: VersionState["workspace"],
): Expected {
  if (profile === "client" || profile === "guest") return "visibility";
  if (workspace === "suspended") return "read_only";
  const closed = category === "approved" || category === "delivered" || category === "archived";
  const verdict: Expected = (closed ? MANAGERS : STAFF).includes(profile) ? true : "role";
  return readOnly("delete", workspace, verdict);
}

/** Naming an assignee grants access, so only owners and PMs do it (§5.6). */
export function expectedTaskAssign(profile: Profile, workspace: VersionState["workspace"]): Expected {
  if (profile === "client" || profile === "guest") return "visibility";
  if (workspace === "suspended") return "read_only";
  return readOnly("assign", workspace, MANAGERS.includes(profile) ? true : "role");
}

export interface VersionRemovalState {
  readonly own: boolean;
  /** A review request points at the version. */
  readonly history: boolean;
  /** It is the deliverable's current version. */
  readonly current: boolean;
  readonly status: "draft" | "approved";
  readonly delivered: boolean;
  readonly workspace: VersionState["workspace"];
}

export function expectedVersionDelete(profile: Profile, s: VersionRemovalState): Expected {
  // The fixture version is client-visible, so clients and guests see it.
  if (s.workspace === "suspended") return "read_only";
  const may = MANAGERS.includes(profile) || (s.own && (profile === "editor" || profile === "scriptwriter"));
  let verdict: Expected = may ? true : "role";
  if (may && (s.history || (s.current && (s.status === "approved" || s.delivered)))) verdict = "state";
  return readOnly("delete_version", s.workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Projects, members and the workspace (A5.3b)                         */
/* ------------------------------------------------------------------ */

export const PROJECT_RULES = {
  view: EVERYONE,
  upload: STAFF,
  upload_client_visible: MANAGERS,
  share_link_create: MANAGERS,
  update: MANAGERS,
  delete: MANAGERS,
  view_members: STAFF,
  view_project_files: STAFF,
  manage_access: MANAGERS,
  create_folder: STAFF,
  delete_folder: MANAGERS,
  create_task: STAFF,
  create_closed_task: MANAGERS,
  assign: MANAGERS,
  assign_raw: MANAGERS,
} as const satisfies Record<string, readonly Profile[]>;

/**
 * `member`: editors and scriptwriters have a project assignment, clients a grant.
 * Owners, PMs and the guest's link ignore it.
 */
export function expectedProject(
  profile: Profile,
  action: keyof typeof PROJECT_RULES,
  member: boolean,
  workspace: VersionState["workspace"],
): Expected {
  const scoped = profile === "editor" || profile === "scriptwriter" || profile === "client";
  if (scoped && !member) return "not_member";
  if (workspace === "suspended") return "read_only";
  const who: readonly Profile[] = PROJECT_RULES[action];
  return readOnly(action, workspace, who.includes(profile) ? true : "role");
}

/** Tree A (FOLDERS-V2-AND-HIERARCHY-PLAN §3). Creating one is `manage_projects` on the workspace. */
export const CONTAINER_RULES = {
  view: EVERYONE,
  update: MANAGERS,
  delete: MANAGERS,
} as const satisfies Record<string, readonly Profile[]>;

/**
 * What lies below the container, for the actor. Only a project they are assigned
 * to (staff) or one with work they can open (client) shows the way to it.
 */
export const CONTAINER_CASES = [
  { label: "their project below", leadsToWork: true, ownClient: true },
  { label: "only a project of one of their tasks below", leadsToWork: false, ownClient: true, tasked: true },
  { label: "only hidden projects below", leadsToWork: false, ownClient: true },
  { label: "empty", leadsToWork: false, ownClient: true },
  { label: "another client's", leadsToWork: false, ownClient: false },
] as const;

export function expectedContainer(
  profile: Profile,
  action: keyof typeof CONTAINER_RULES,
  below: { readonly leadsToWork: boolean; readonly ownClient: boolean },
  workspace: VersionState["workspace"],
): Expected {
  // The reason is in the answer, so a hidden container gives the one an unknown id gives.
  if (profile === "guest") return "not_found";
  if (!MANAGERS.includes(profile) && !below.leadsToWork) return "not_found";
  if (profile === "client" && !below.ownClient) return "not_found";
  if (workspace === "suspended") return "read_only";
  const who: readonly Profile[] = CONTAINER_RULES[action];
  return readOnly(action, workspace, who.includes(profile) ? true : "role");
}

/** Tree B (FOLDERS-V2-AND-HIERARCHY-PLAN §9). `own`: what they created or uploaded themselves. */
export const RAW_RULES = {
  raw_folder: { view: STAFF, create_folder: STAFF, upload: STAFF, update: "own", delete: MANAGERS, assign_raw: MANAGERS },
  project_file: { view: STAFF, download: STAFF, update: "own", delete: "own", assign_raw: MANAGERS },
} as const satisfies Record<string, Record<string, readonly Profile[] | "own">>;

/** `project`: how an editor or scriptwriter has the project; managers have every one. */
export const RAW_CASES = [
  { label: "in a project of theirs", project: "assigned", itemAssigned: false, own: false },
  { label: "their own, in a project of theirs", project: "assigned", itemAssigned: false, own: true },
  { label: "assigned to them, or below that, with only a task", project: "task", itemAssigned: true, own: false },
  { label: "their own and assigned to them, with only a task", project: "task", itemAssigned: true, own: true },
  { label: "a sibling or the parent, with only a task", project: "task", itemAssigned: false, own: false },
  { label: "their own, not assigned, with only a task", project: "task", itemAssigned: false, own: true },
  { label: "assigned to them, the task is gone", project: "none", itemAssigned: true, own: false },
] as const;

export function expectedRaw(
  profile: Profile,
  kind: keyof typeof RAW_RULES,
  action: string,
  item: Pick<(typeof RAW_CASES)[number], "project" | "itemAssigned" | "own">,
  workspace: VersionState["workspace"],
): Expected {
  // Raw footage does not exist for a client or a guest, whatever they were granted.
  if (profile === "client" || profile === "guest") return "not_found";
  const manager = MANAGERS.includes(profile);
  if (!manager && item.project === "none") return "not_found";
  if (!manager && item.project === "task" && !item.itemAssigned) return "not_found";
  if (workspace === "suspended") return "read_only";
  const who = (RAW_RULES[kind] as Record<string, readonly Profile[] | "own">)[action]!;
  let allowed = manager || (who === "own" ? item.own : who.includes(profile));
  // An assignment opens the item and nothing more.
  if (!manager && item.project === "task") allowed = action === "view" || action === "download";
  return readOnly(action, workspace, allowed ? true : "role");
}

/**
 * Something in its 30 days (MASTER P3-A2). `project`: how an editor or
 * scriptwriter has the project now; `onTask`: the item is the video of their
 * task, or a raw item; `own`: they deleted it.
 */
export const DELETED_CASES = [
  { label: "a video in a project of theirs, deleted by them", kind: "deliverable", project: "assigned", onTask: false, own: true },
  { label: "a video in a project of theirs, deleted by someone else", kind: "deliverable", project: "assigned", onTask: false, own: false },
  { label: "a version of the video of their task, deleted by them", kind: "version", project: "task", onTask: true, own: true },
  { label: "a video of another task, deleted by them", kind: "deliverable", project: "task", onTask: false, own: true },
  { label: "a raw file, deleted by them, with only a task left", kind: "project_file", project: "task", onTask: false, own: true },
  { label: "a video, deleted by them, the project no longer theirs", kind: "deliverable", project: "none", onTask: false, own: true },
  { label: "a folder of Tree A", kind: "project_container", project: "none", onTask: false, own: false },
] as const;

export function expectedRestore(
  profile: Profile,
  item: (typeof DELETED_CASES)[number],
  workspace: VersionState["workspace"],
): Expected {
  if (profile === "client" || profile === "guest") return "not_found";
  const manager = MANAGERS.includes(profile);
  const sees = item.project === "assigned" || item.onTask || (item.kind === "project_file" && item.own && item.project === "task");
  if (!manager && !sees) return "not_found";
  if (workspace === "suspended") return "read_only";
  return readOnly("restore", workspace, manager || item.own ? true : "role");
}

/* ------------------------------------------------------------------ */
/* Scripts (SCRIPTS-V2-PLAN §3)                                        */
/* ------------------------------------------------------------------ */

/**
 * `project`: how an editor or scriptwriter has the script's project; `null` is a script
 * without one. `own`: they created it. `member`: it is shared with them by name.
 */
export const SCRIPT_CASES = [
  { label: "workspace, no project", visibility: "workspace", project: null, own: false, member: false },
  { label: "workspace, in a project not theirs", visibility: "workspace", project: "none", own: false, member: false },
  { label: "project, assigned to it", visibility: "project", project: "assigned", own: false, member: false },
  { label: "project, only a task there", visibility: "project", project: "task", own: false, member: false },
  { label: "project, not theirs", visibility: "project", project: "none", own: false, member: false },
  { label: "project, not theirs, a name on it", visibility: "project", project: "none", own: false, member: true },
  { label: "project, their own, no longer on the project", visibility: "project", project: "none", own: true, member: false },
  { label: "project, but it has none", visibility: "project", project: null, own: false, member: false },
  { label: "restricted, shared with them", visibility: "restricted", project: "none", own: false, member: true },
  { label: "restricted, not shared, assigned to the project", visibility: "restricted", project: "assigned", own: false, member: false },
  { label: "restricted, their own", visibility: "restricted", project: null, own: true, member: false },
] as const;
export type ScriptCase = (typeof SCRIPT_CASES)[number];

export interface ScriptState {
  readonly archived: boolean;
  /** A review request points at one of its versions. */
  readonly history: boolean;
  readonly workspace: VersionState["workspace"];
}

type ScriptRule = {
  readonly who: readonly Profile[];
  /** Also these, on a script they created. */
  readonly own?: readonly Profile[];
  readonly state?: (s: ScriptState) => boolean;
};
const WRITERS: readonly Profile[] = ["owner", "pm", "scriptwriter"];

export const SCRIPT_RULES = {
  view: { who: STAFF },
  update: { who: WRITERS, state: (s) => !s.archived },
  publish_version: { who: WRITERS, state: (s) => !s.archived },
  comment_internal: { who: STAFF },
  convert: { who: MANAGERS, state: (s) => !s.archived },
  manage_access: { who: MANAGERS, own: ["scriptwriter"] },
  export: { who: STAFF },
  share_link_create: { who: MANAGERS },
  archive: { who: MANAGERS, state: (s) => !s.archived },
  unarchive: { who: MANAGERS, state: (s) => s.archived },
  delete: { who: MANAGERS, own: ["scriptwriter"], state: (s) => !s.history },
} as const satisfies Record<string, ScriptRule>;

/** A hidden script gives the answer an unknown id gives: the reason is in the body. */
export function expectedScript(
  profile: Profile,
  action: keyof typeof SCRIPT_RULES,
  c: Pick<ScriptCase, "visibility" | "project" | "own" | "member">,
  s: ScriptState,
): Expected {
  if (profile === "client" || profile === "guest") return "not_found"; // never the live draft
  const sees =
    MANAGERS.includes(profile) ||
    c.own ||
    c.visibility === "workspace" ||
    (c.visibility === "project" && c.project === "assigned") ||
    (c.visibility === "restricted" && c.member);
  if (!sees) return "not_found";
  if (s.workspace === "suspended") return "read_only";
  const rule: ScriptRule = SCRIPT_RULES[action];
  let verdict: Expected = true;
  if (!rule.who.includes(profile) && !(rule.own?.includes(profile) && c.own)) verdict = "role";
  else if (rule.state && !rule.state(s)) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

/** As `VERSION_SITUATIONS`, for a version that is published or a snapshot; a snapshot is never reviewed. */
export const SCRIPT_VERSION_SITUATIONS = [
  { published: false, review: "draft", request: null },
  { published: true, review: "draft", request: null },
  { published: true, review: "in_review", request: "internal" },
  { published: true, review: "in_review", request: "client" },
  { published: true, review: "internal_approved", request: null },
  { published: true, review: "changes_requested", request: null },
  { published: true, review: "approved", request: null },
  { published: true, review: "superseded", request: null },
] as const;

export interface ScriptVersionState {
  readonly published: boolean;
  readonly review: VersionState["review"];
  readonly request: VersionState["request"];
  readonly clientVisible: boolean;
  readonly clientDownload: boolean;
  readonly archived: boolean;
  /** Whether the client has the script's project: granted, not granted, or the script has none. */
  readonly project: "granted" | "other" | null;
  readonly seat: SeatState;
  /** The actor published it / requested the review. */
  readonly publisher: boolean;
  readonly requester: boolean;
  readonly workspace: VersionState["workspace"];
  readonly link: VersionState["link"];
  readonly verified: boolean;
}

type ScriptVersionRule = {
  readonly who: readonly Profile[];
  readonly when?: Partial<Record<Profile, (s: ScriptVersionState) => boolean>>;
  readonly link?: (s: ScriptVersionState) => boolean;
  readonly client?: (s: ScriptVersionState) => boolean;
  readonly needsRequest?: boolean;
  readonly state?: (s: ScriptVersionState) => boolean;
};
const mayOpen = (s: ScriptVersionState) => s.request === null && !s.archived;
const askedFor = { editor: (s: ScriptVersionState) => s.requester, scriptwriter: (s: ScriptVersionState) => s.requester, client: (s: ScriptVersionState) => s.requester };

/** §3 of the plan: as a video version, but the publisher made it, and no internal review comes first. */
export const SCRIPT_VERSION_RULES = {
  view: { who: EVERYONE },
  download: { who: EVERYONE, client: (s) => s.clientDownload, link: (s) => s.link.canDownload && s.clientDownload },
  comment: { who: EVERYONE, link: (s) => s.link.mode === "review" && s.link.canComment },
  comment_internal: { who: STAFF },
  comment_client: { who: [...MANAGERS, "client", "guest"], link: (s) => s.link.mode === "review" && s.link.canComment },
  resolve: { who: STAFF },
  set_client_visible: { who: MANAGERS },
  set_download_access: { who: MANAGERS },
  request_review_internal: {
    who: MANAGERS,
    when: { scriptwriter: (s) => s.publisher },
    state: (s) => mayOpen(s) && s.review === "draft",
  },
  request_review_client: { who: MANAGERS, state: (s) => mayOpen(s) && (s.review === "draft" || s.review === "internal_approved") },
  cancel_request: { who: MANAGERS, when: askedFor, needsRequest: true },
  amend_reviewers: { who: MANAGERS, when: askedFor, needsRequest: true },
} as const satisfies Record<string, ScriptVersionRule>;

export type ScriptVersionAction = keyof typeof SCRIPT_VERSION_RULES | "approve" | "request_changes";

export function expectedScriptVersion(profile: Profile, action: ScriptVersionAction, s: ScriptVersionState): Expected {
  if (profile === "client" || profile === "guest") {
    if (!s.published || !s.clientVisible || s.archived) return "not_found";
    // A guest has the link; a client needs the project.
    if (profile === "client" && s.project !== "granted") return "not_found";
  }
  if (s.workspace === "suspended") return "read_only";
  if (action === "approve" || action === "request_changes") {
    return readOnly(
      action,
      s.workspace,
      expectedDecide(profile, { ...s, processing: "ready", uploader: s.publisher, assignee: false, requireInternalReview: false }),
    );
  }
  const rule: ScriptVersionRule = SCRIPT_VERSION_RULES[action];
  let verdict: Expected = true;
  if (rule.needsRequest && s.request === null) verdict = "not_found";
  else if (!rule.who.includes(profile) && !rule.when?.[profile]?.(s)) verdict = "role";
  else if (profile === "client" && rule.client && !rule.client(s)) verdict = "role";
  else if (profile === "guest" && rule.link && !rule.link(s)) verdict = "link_permission";
  // A snapshot is the script's history: it is read, and nothing else happens to it.
  else if ((!s.published && action !== "view") || (rule.state && !rule.state(s))) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

export interface ScriptCommentState {
  /** On a published version, or the team's own on the live draft. */
  readonly on: "version" | "draft";
  readonly audience: "internal" | "client";
  readonly deleted: boolean;
  readonly own: boolean;
  readonly workspace: VersionState["workspace"];
  readonly link: VersionState["link"];
}

export function expectedScriptComment(profile: Profile, action: keyof typeof COMMENT_RULES, s: ScriptCommentState): Expected {
  if ((profile === "client" || profile === "guest") && (s.on === "draft" || s.audience === "internal")) return "not_found";
  if (s.workspace === "suspended") return "read_only";
  const allowed: Record<typeof action, boolean> = {
    view: true,
    comment: true,
    // Everyone on the team, scriptwriters included: `comment_script` resolves today.
    resolve: STAFF.includes(profile) || (profile === "client" && s.own),
    change_audience: MANAGERS.includes(profile) && s.on === "version",
  };
  let verdict: Expected = true;
  if (!allowed[action]) verdict = "role";
  else if (action === "comment" && profile === "guest" && !(s.link.mode === "review" && s.link.canComment)) verdict = "link_permission";
  else if (action !== "view" && s.deleted) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

/* ------------------------------------------------------------------ */
/* Storyboards (STORYBOARDS-PLAN §3)                                   */
/* ------------------------------------------------------------------ */

/** How an editor or scriptwriter has the board's project; managers have every one. */
export const STORYBOARD_ACCESS = ["assigned", "task", "none"] as const;
export type StoryboardAccess = (typeof STORYBOARD_ACCESS)[number];

export const STORYBOARD_RULES = {
  view: { who: STAFF },
  update: { who: STAFF, state: (s) => !s.archived },
  publish_version: { who: STAFF, state: (s) => !s.archived },
  comment_internal: { who: STAFF },
  export: { who: STAFF },
  share_link_create: { who: MANAGERS },
  archive: { who: MANAGERS, state: (s) => !s.archived },
  unarchive: { who: MANAGERS, state: (s) => s.archived },
  delete: { who: MANAGERS, state: (s) => !s.history },
} as const satisfies Record<string, ScriptRule>;

const reaches = (profile: Profile, access: StoryboardAccess) => MANAGERS.includes(profile) || access === "assigned";

export function expectedStoryboard(profile: Profile, action: keyof typeof STORYBOARD_RULES, access: StoryboardAccess, s: ScriptState): Expected {
  if (profile === "client" || profile === "guest") return "not_found"; // never the live board
  if (!reaches(profile, access)) return "not_found";
  if (s.workspace === "suspended") return "read_only";
  const rule: ScriptRule = STORYBOARD_RULES[action];
  let verdict: Expected = true;
  if (!rule.who.includes(profile)) verdict = "role";
  else if (rule.state && !rule.state(s)) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

export interface StoryboardVersionState extends Omit<ScriptVersionState, "published" | "project"> {
  /** Whether the client has the board's project. */
  readonly project: "granted" | "other";
  readonly access: StoryboardAccess;
}

/** As a script version, but any of the team in the project publishes and asks the team about their own. */
export function expectedStoryboardVersion(profile: Profile, action: ScriptVersionAction, s: StoryboardVersionState): Expected {
  if (profile === "client" || profile === "guest") {
    if (!s.clientVisible || s.archived) return "not_found";
    if (profile === "client" && s.project !== "granted") return "not_found";
  } else if (!reaches(profile, s.access)) {
    return "not_found";
  }
  if (s.workspace === "suspended") return "read_only";
  if (action === "approve" || action === "request_changes") {
    return readOnly(
      action,
      s.workspace,
      expectedDecide(profile, { ...s, processing: "ready", uploader: s.publisher, assignee: false, requireInternalReview: false }),
    );
  }
  const asksOwn = action === "request_review_internal" && (profile === "editor" || profile === "scriptwriter") && s.publisher;
  const rule: ScriptVersionRule = SCRIPT_VERSION_RULES[action];
  const state = { ...s, published: true, project: s.project } satisfies ScriptVersionState;
  let verdict: Expected = true;
  if (rule.needsRequest && s.request === null) verdict = "not_found";
  else if (!rule.who.includes(profile) && !asksOwn && !(action !== "request_review_internal" && rule.when?.[profile]?.(state))) verdict = "role";
  else if (profile === "client" && rule.client && !rule.client(state)) verdict = "role";
  else if (profile === "guest" && rule.link && !rule.link(state)) verdict = "link_permission";
  else if (rule.state && !rule.state(state)) verdict = "state";
  return readOnly(action, s.workspace, verdict);
}

const OWNER_ONLY: readonly Profile[] = ["owner"];

export const WORKSPACE_RULES = {
  view: [...STAFF, "client"],
  view_studio: STAFF,
  manage_projects: MANAGERS,
  claim_project: MANAGERS,
  request_project_access: ["editor"],
  view_team: MANAGERS,
  manage_team: MANAGERS,
  grant_privileged_role: OWNER_ONLY,
  view_team_workload: MANAGERS,
  view_share_links: MANAGERS,
  view_payouts: ["owner", "pm", "editor"],
  view_all_payouts: MANAGERS,
  manage_payouts: OWNER_ONLY,
  request_payout: ["editor"],
  view_billing: OWNER_ONLY,
  billing_pay: OWNER_ONLY,
  billing_purchase_storage: OWNER_ONLY,
  manage_notifications: [...STAFF, "client"],
  save_view_preferences: [...STAFF, "client"],
  save_dashboard: STAFF,
  manage_library: MANAGERS,
  manage_guides: MANAGERS,
  send_message: STAFF,
  manage_channels: MANAGERS,
  moderate_messages: MANAGERS,
  comment_script: STAFF,
  write_script: ["owner", "pm", "scriptwriter"],
  approve_script: MANAGERS,
  create_script: ["owner", "pm", "scriptwriter"],
  manage_templates: MANAGERS,
} as const satisfies Record<string, readonly Profile[]>;

export function expectedWorkspace(
  profile: Profile,
  action: keyof typeof WORKSPACE_RULES,
  workspace: VersionState["workspace"],
): Expected {
  if (profile === "guest") return "visibility";
  if (workspace === "suspended") return "read_only";
  const who: readonly Profile[] = WORKSPACE_RULES[action];
  return readOnly(action, workspace, who.includes(profile) ? true : "role");
}

export const MEMBER_TARGET_ROLES = [
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
  "client_reviewer",
] as const;

/** A PM manages editors, scriptwriters and clients only. */
export function expectedMember(
  profile: Profile,
  action: "update_member" | "remove_member",
  target: (typeof MEMBER_TARGET_ROLES)[number],
  workspace: VersionState["workspace"],
): Expected {
  if (profile === "client" || profile === "guest") return "visibility";
  if (workspace === "suspended") return "read_only";
  const lesser = target === "editor" || target === "scriptwriter" || target === "client_reviewer";
  const may = profile === "owner" || (profile === "pm" && lesser);
  return readOnly(action, workspace, may ? true : "role");
}

/* ------------------------------------------------------------------ */
/* Canvases (CANVAS-MODE-PLAN §5)                                      */
/* ------------------------------------------------------------------ */

export const CANVAS_RULES = {
  view: STAFF,
  update: STAFF,
  publish_version: MANAGERS,
  comment_internal: STAFF,
  share_link_create: MANAGERS,
} as const satisfies Record<string, readonly Profile[]>;

/** The live board: the team of the project, and nobody outside whatever they hold. */
export function expectedCanvas(profile: Profile, action: keyof typeof CANVAS_RULES, access: StoryboardAccess, workspace: VersionState["workspace"]): Expected {
  if (profile === "client" || profile === "guest") return "not_found";
  if (!reaches(profile, access)) return "not_found";
  if (workspace === "suspended") return "read_only";
  const rule: readonly Profile[] = CANVAS_RULES[action];
  return readOnly(action, workspace, rule.includes(profile) ? true : "role");
}

export const CANVAS_PUBLICATION_ACTIONS = ["view", "comment", "comment_internal", "comment_client", "resolve"] as const;

export interface CanvasPublicationState {
  readonly access: StoryboardAccess;
  readonly project: "granted" | "other";
  /** Neither replaced nor withdrawn. */
  readonly current: boolean;
  readonly workspace: VersionState["workspace"];
  readonly link: VersionState["link"];
}

export function expectedCanvasPublication(profile: Profile, action: (typeof CANVAS_PUBLICATION_ACTIONS)[number], s: CanvasPublicationState): Expected {
  if (profile === "client" || profile === "guest") {
    if (!s.current) return "not_found";
    if (profile === "client" && s.project !== "granted") return "not_found";
  } else if (!reaches(profile, s.access)) {
    return "not_found";
  }
  if (s.workspace === "suspended") return "read_only";
  const outside = profile === "client" || profile === "guest";
  const mayComment = profile !== "guest" || (s.link.mode === "review" && s.link.canComment);
  let verdict: Expected = true;
  if (action === "comment_internal") verdict = outside ? "role" : true;
  else if (action === "comment") verdict = mayComment ? true : "link_permission";
  // A new thread the client reads is a manager's on the team's side.
  else if (action === "comment_client") verdict = !outside && !MANAGERS.includes(profile) ? "role" : mayComment ? true : "link_permission";
  // At publication level a client has nothing of their own to resolve.
  else if (action === "resolve") verdict = outside ? "role" : true;
  return readOnly(action, s.workspace, verdict);
}
