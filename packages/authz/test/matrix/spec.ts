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
 *   → role / link_permission → separation_of_duties → not_assigned_reviewer
 *   → email_unverified → state → read_only (read-only lock; outranks state).
 */
import type { DenyReason } from "../../src/actions.js";

export const PROFILES = ["owner", "pm", "editor", "scriptwriter", "client", "guest"] as const;
export type Profile = (typeof PROFILES)[number];

const MANAGERS: readonly Profile[] = ["owner", "pm"];
const STAFF: readonly Profile[] = ["owner", "pm", "editor", "scriptwriter"];
const EVERYONE: readonly Profile[] = PROFILES;

/** §5.7 allowlist, as actions (plus Q5: downloading originals). */
export const READ_ONLY_ALLOWLIST = ["view", "download", "share_link_revoke"] as const;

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
  resolve: { who: ["owner", "pm", "editor"] },
  set_client_visible: { who: MANAGERS, state: ready },
  request_review_internal: {
    who: MANAGERS,
    when: { editor: (s) => s.uploader || s.assignee },
    state: opensInternal,
  },
  request_review_client: { who: MANAGERS, state: opensClient },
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
  } else if (s.uploader) {
    return "separation_of_duties";
  }
  // Clients and guests decide only at the client stage (D10, A5.1 Q2).
  if ((profile === "client" || profile === "guest") && s.request !== "client") return "not_assigned_reviewer";
  if (s.seat === "none" || s.seat === "ineligible") return "not_assigned_reviewer";
  if (profile === "guest" && !s.verified) return "email_unverified";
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
  delete_deliverable: {
    who: MANAGERS,
    own: ["editor", "scriptwriter"],
    state: (s: DeliverableState) => s.status !== "approved" && !s.delivered && !s.history,
  },
  share_link_create: { who: MANAGERS },
} as const;

export function expectedDeliverable(
  profile: Profile,
  action: keyof typeof DELIVERABLE_RULES,
  s: DeliverableState,
): Expected {
  if ((profile === "client" || profile === "guest") && !s.clientVisible) return "visibility";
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
export function expectedPayout(profile: Profile, action: "view" | "payout_settle", s: PayoutState): Expected {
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
