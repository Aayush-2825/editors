import {
  actorMatches,
  payoutRequestMachine,
  reviewRequestMachine,
  shareLinkMachine,
  SYSTEM_ACTOR,
  taskMachine,
  versionReviewMachine,
  type AnyMachine,
  type UserActor,
  type VersionReviewCommand,
} from "@repo/domain";
import { RESTRICTED_EDITOR_CATEGORIES } from "@repo/shared";
import { ALLOW, deny, type Action, type Decision } from "../actions.js";
import { isManager, type Actor, type MemberRole } from "../actor.js";
import { domainActorFor, findSeat } from "../actor-classes.js";
import type { ChannelFacts, CommentFacts, PolicyContext, ReviewRequestFacts, ShareLinkFacts, VersionFacts } from "../policy-context.js";
import type { Target } from "./target.js";

/**
 * The §5.6 matrix, §5.5 separation of duties and the resource state, for an
 * actor who may already see the resource. Role and duty checks come before
 * state, so `state` reaches only someone who could otherwise act.
 *
 * Reasons: `role` for what a role may never do (including §5.5 #2 and #4);
 * `separation_of_duties` for the row-data duties (uploader ≠ decider, D13);
 * `not_assigned_reviewer` for deciding without an eligible seat;
 * `not_found` for a request action on a version with no open request.
 */
export function actionRule(ctx: PolicyContext, target: Target, action: Action): Decision {
  const decision = ruleOf(ctx, target, action);
  // A snapshot of a script is its history: it is read, and nothing else happens to it.
  const snapshot = target.ref.kind === "script_version" && target.scriptVersion?.published === false;
  return decision.allow && snapshot && action !== "view" ? deny("state") : decision;
}

function ruleOf(ctx: PolicyContext, target: Target, action: Action): Decision {
  const { actor } = ctx;
  switch (action) {
    case "view":
      return ALLOW;
    case "download":
      return download(ctx, target);
    case "comment":
      return comment(ctx, target);
    case "comment_internal":
      return actor.kind === "member" ? ALLOW : deny("role");
    // A new top-level comment the client can read. Staff need to be managers (D9).
    case "comment_client":
      if (actor.kind === "member" && !isManager(actor)) return deny("role");
      return comment(ctx, target);
    case "resolve":
      return resolve(actor, target);
    case "change_audience":
      // A comment on a task or beside a live draft is the team's for good.
      if (!isManager(actor) || (target.comment && !isOnVersion(target.comment))) return deny("role");
      if (otherCompanysNote(target)) return deny("state", "COMMENT_COMPANY_CHANGED");
      return target.comment?.deleted ? deny("state") : ALLOW;
    case "set_client_visible":
      if (!isManager(actor)) return deny("role");
      return reviewed(ctx, target)?.processingStatus === "ready" ? ALLOW : deny("state");
    case "upload":
      if (actor.kind !== "member") return deny("role");
      // A new deliverable needs project membership; task-scoped access covers its own tasks only.
      if ((target.ref.kind === "project" || target.raw) && !inProject(ctx, target)) return deny("role");
      if (target.ref.kind === "deliverable" && target.deliverable?.delivered) {
        return deny("state", "DELIVERABLE_DELIVERED"); // D7
      }
      if (target.ref.kind === "deliverable" && target.deliverable?.isArchived) return deny("state");
      return ALLOW;
    case "request_review_internal":
      return requestReview(ctx, target, "open_internal_review");
    case "request_review_client":
      return requestReview(ctx, target, "open_client_review");
    case "send_to_client": {
      const reveal = actionRule(ctx, target, "set_client_visible");
      return reveal.allow ? requestReview(ctx, target, "open_client_review") : reveal;
    }
    case "cancel_request":
      return requestCommand(actor, target, "cancel");
    case "amend_reviewers":
      return requestCommand(actor, target, "amend_reviewers");
    case "approve":
    case "request_changes":
      return decide(ctx, target);
    case "deliver":
      if (target.ref.kind === "task") return taskCommand(actor, target, "deliver");
      if (!isManager(actor)) return deny("role");
      return target.deliverable?.status === "approved" &&
        !target.deliverable.delivered &&
        !target.deliverable.isArchived
        ? ALLOW
        : deny("state");
    case "reopen":
      if (target.ref.kind === "task") return taskCommand(actor, target, "reopen");
      if (!isManager(actor)) return deny("role");
      return target.deliverable?.delivered ? ALLOW : deny("state");
    case "archive":
      if (target.channel) return manageChannel(actor, target.channel);
      if (target.ref.kind === "task") return taskCommand(actor, target, "archive");
      if (!isManager(actor)) return deny("role");
      return (target.deliverable ?? target.script ?? target.storyboard)?.isArchived ? deny("state") : ALLOW;
    // A `state` denial of archive or unarchive on a deliverable is not the HTTP answer: the
    // route falls through to the command, which answers 409 INVALID_TRANSITION under its locks.
    case "unarchive":
      if (!isManager(actor)) return deny("role");
      return (target.deliverable ?? target.script ?? target.storyboard)?.isArchived ? ALLOW : deny("state");
    case "delete_deliverable":
      return deleteDeliverable(actor, target);
    case "set_payable_editor":
      return allowRoles(actor, MANAGERS);
    case "share_link_create":
      return isManager(actor) ? ALLOW : deny("role");
    case "share_link_revoke": {
      const link = target.shareLink;
      if (!link) return deny("not_found");
      return machineDecision(shareLinkMachine, link.status, "revoke", domainActorFor(actor));
    }
    case "payout_settle":
      return payoutSettle(ctx, target);
    case "payout_reject": {
      const payout = target.payout;
      if (!payout) return deny("not_found");
      return machineDecision(payoutRequestMachine, payout.status, "reject", domainActorFor(actor));
    }
    case "billing_pay":
    case "billing_purchase_storage":
      return allowRoles(actor, OWNER);
    case "update":
      if (target.script) return writeScript(actor, target, SCRIPT_WRITERS);
      if (target.storyboard) return writeBoard(ctx, target);
      if (target.canvas) return inProject(ctx, target) ? allowRoles(actor, STAFF) : deny("role");
      if (target.raw) return ownRaw(ctx, target);
      if (target.ref.kind === "project" || target.ref.kind === "project_container") return allowRoles(actor, MANAGERS);
      // Content edits of a task or deliverable; status changes are domain commands.
      // Role first: `state` reaches only someone who could otherwise act.
      if (actor.kind !== "member") return deny("role");
      return target.ref.kind === "deliverable" && target.deliverable?.isArchived ? deny("state") : ALLOW;
    case "publish_version":
      if (target.canvas) return allowRoles(actor, MANAGERS);
      return target.storyboard ? writeBoard(ctx, target) : writeScript(actor, target, SCRIPT_WRITERS);
    case "create_storyboard":
      return inProject(ctx, target) ? allowRoles(actor, STAFF) : deny("role");
    case "convert":
      return writeScript(actor, target, MANAGERS);
    case "delete":
      if (target.storyboard) {
        const may = allowRoles(actor, MANAGERS);
        return may.allow && target.storyboard.hasHistory ? deny("state", "HAS_REVIEW_HISTORY") : may;
      }
      if (target.script) {
        const may = ownScript(actor, target);
        return may.allow && target.script.hasHistory ? deny("state", "SCRIPT_HAS_REVIEW_HISTORY") : may;
      }
      if (target.ref.kind === "raw_folder") return allowRoles(actor, MANAGERS);
      if (target.raw) return ownRaw(ctx, target);
      if (target.ref.kind === "project" || target.ref.kind === "project_container") return allowRoles(actor, MANAGERS);
      return deleteTask(actor, target);
    case "delete_version":
      return deleteVersion(actor, target);
    // Owners and PMs, or whoever deleted it (visibility has asked that they still see it).
    case "restore":
      if (actor.kind !== "member") return deny("role");
      return isManager(actor) || target.deleted?.deletedById === actor.userId ? ALLOW : deny("role");
    case "set_download_access":
    case "upload_client_visible":
    case "manage_upload":
    case "assign":
    case "delete_folder":
    case "create_closed_task":
    case "assign_raw":
      return allowRoles(actor, MANAGERS);
    case "manage_access":
      return target.script ? ownScript(actor, target) : allowRoles(actor, MANAGERS);
    case "view_members":
    case "export":
      return allowRoles(actor, STAFF);
    // A task alone shows its project, not the project's files.
    case "view_project_files":
      if (!inProject(ctx, target)) return deny("role");
      return allowRoles(actor, STAFF);
    case "create_folder":
    case "create_task":
      if (!inProject(ctx, target)) return deny("role");
      return allowRoles(actor, STAFF);
    case "update_member":
    case "remove_member":
      return manageMember(actor, target);
    case "react":
      if (target.message?.deleted) return deny("state");
    // falls through
    case "post":
      if (otherCompanys(target)) return deny("state", "CHANNEL_COMPANY_CHANGED");
      return target.channel?.isArchived || target.channel?.projectArchived ? deny("state") : ALLOW;
    case "manage_channel":
      return target.channel ? manageChannel(actor, target.channel) : deny("role");
    case "edit_message": {
      if (!ownMessage(actor, target)) return deny("role");
      if (otherCompanys(target)) return deny("state", "CHANNEL_COMPANY_CHANGED");
      return target.message?.deleted || target.channel?.isArchived || target.channel?.projectArchived ? deny("state") : ALLOW;
    }
    case "delete_message": {
      // A manager moderates any channel but a direct message.
      const may = ownMessage(actor, target) || (isManager(actor) && target.channel?.kind !== "dm");
      if (!may) return deny("role");
      return target.message?.deleted ? deny("state") : ALLOW;
    }
    case "pin_message":
      return target.message?.deleted ? deny("state") : allowRoles(actor, MANAGERS);
    case "view_studio":
    case "save_dashboard":
    case "send_message":
    case "comment_script":
      return allowRoles(actor, STAFF);
    case "write_script":
    case "create_script":
      return allowRoles(actor, SCRIPT_WRITERS);
    // Asking to be assigned to a project (B2c): owners and PMs already have every one.
    case "request_project_access":
      return allowRoles(actor, ["editor"]);
    // `claim_project` assigns yourself to a project: a grant, so managers only.
    case "manage_projects":
    case "claim_project":
    case "view_team":
    case "manage_team":
    case "view_team_workload":
    case "view_share_links":
    case "view_all_payouts":
    case "manage_library":
    case "manage_guides":
    case "manage_channels":
    case "moderate_messages":
    case "approve_script":
    case "manage_templates":
      return allowRoles(actor, MANAGERS);
    case "grant_privileged_role":
    case "manage_payouts":
    case "view_billing":
      return allowRoles(actor, OWNER);
    case "view_payouts":
      return allowRoles(actor, ["agency_owner", "project_manager", "editor"]);
    case "request_payout":
      return allowRoles(actor, ["editor"]);
    case "manage_notifications":
    case "save_view_preferences":
      return actor.kind === "member" || actor.kind === "client" ? ALLOW : deny("role");
  }
}

const OWNER: readonly MemberRole[] = ["agency_owner"];
const MANAGERS: readonly MemberRole[] = ["agency_owner", "project_manager"];
const STAFF: readonly MemberRole[] = ["agency_owner", "project_manager", "editor", "scriptwriter"];
const SCRIPT_WRITERS: readonly MemberRole[] = ["agency_owner", "project_manager", "scriptwriter"];
/** The roles a project manager may invite, change or remove. */
const PM_MANAGEABLE = new Set(["editor", "scriptwriter", "client_reviewer"]);

function allowRoles(actor: Actor, roles: readonly MemberRole[]): Decision {
  return actor.kind === "member" && roles.includes(actor.role) ? ALLOW : deny("role");
}

/** Owners and PMs work workspace-wide; other staff need a `project_member_assignments` row. */
function inProject(ctx: PolicyContext, target: Target): boolean {
  if (isManager(ctx.actor) || ctx.memberProjectIds === null) return true;
  return ctx.memberProjectIds.has(target.raw?.projectId ?? target.project?.id ?? "");
}

/** A client channel whose project has since moved to another company: its history is read, nothing is written into it. */
function otherCompanys(target: Target): boolean {
  return target.channel?.kind === "client" && target.channel.clientId !== target.project?.clientId;
}

/** A note written for a company the project has since left. */
function otherCompanysNote(target: Target): boolean {
  return Boolean(target.comment?.clientId) && target.comment!.clientId !== target.project?.clientId;
}

/** The live script, for whoever may view it: an archived one is put back before it changes. */
function writeScript(actor: Actor, target: Target, roles: readonly MemberRole[]): Decision {
  const may = allowRoles(actor, roles);
  return may.allow && target.script?.isArchived ? deny("state") : may;
}

/** The live board, for the people of its project: an archived one is put back before it changes. */
function writeBoard(ctx: PolicyContext, target: Target): Decision {
  const may = inProject(ctx, target) ? allowRoles(ctx.actor, STAFF) : deny("role");
  return may.allow && target.storyboard?.isArchived ? deny("state") : may;
}

/** A direct message has nothing to manage. */
function manageChannel(actor: Actor, channel: ChannelFacts): Decision {
  const may = channel.kind === "dm" ? deny("role") : allowRoles(actor, MANAGERS);
  return may.allow && channel.isArchived ? deny("state") : may;
}

const ownMessage = (actor: Actor, target: Target): boolean =>
  (actor.kind === "member" || actor.kind === "client") && target.message?.authorUserId === actor.userId;

/** Managers, or the scriptwriter who created it. */
function ownScript(actor: Actor, target: Target): Decision {
  const own = actor.kind === "member" && actor.role === "scriptwriter" && target.script?.createdById === actor.userId;
  return isManager(actor) || own ? ALLOW : deny("role");
}

/** A comment on a version, of a video, script or board: the only kind that can be shown outside. */
const isOnVersion = (comment: CommentFacts): boolean =>
  comment.versionId !== null || Boolean(comment.scriptVersionId) || Boolean(comment.storyboardVersionId) || Boolean(comment.canvasPublicationId);

/** What the review rules ask of a version, whatever it is a version of (STORYBOARDS-PLAN §3, SCRIPTS-V2 §3). */
interface Reviewed extends Pick<VersionFacts, "processingStatus" | "reviewStatus" | "clientDownloadEnabled"> {
  /** Never decides on it (§5.5 #1). Null once their account is gone. */
  readonly madeBy: string | null;
  /** Someone other than a manager who may ask the team to review it. */
  readonly mayAskTeam: (userId: string, role: MemberRole) => boolean;
  /** D2: the client is asked only after the team has approved. */
  readonly requireInternalReview: boolean;
  readonly isArchived: boolean;
}

function reviewed(ctx: PolicyContext, target: Target): Reviewed | null {
  const { version, scriptVersion, storyboardVersion } = target;
  if (version) {
    const { processingStatus, reviewStatus, clientDownloadEnabled, uploadedBy } = version;
    return {
      processingStatus,
      reviewStatus,
      clientDownloadEnabled,
      madeBy: uploadedBy,
      // §5.6: an editor, for their own upload or their task's deliverable.
      mayAskTeam: (userId, role) => role === "editor" && (uploadedBy === userId || target.task?.assigneeId === userId),
      requireInternalReview: ctx.workspace.requireInternalReview,
      isArchived: target.deliverable?.isArchived ?? false,
    };
  }
  if (scriptVersion) {
    const { reviewStatus, clientDownloadEnabled, publishedById } = scriptVersion;
    return {
      // A published version is complete; `actionRule` stops a snapshot.
      processingStatus: "ready",
      reviewStatus,
      clientDownloadEnabled,
      madeBy: publishedById,
      mayAskTeam: (userId, role) => role === "scriptwriter" && publishedById === userId,
      requireInternalReview: false,
      isArchived: target.script?.isArchived ?? false,
    };
  }
  if (storyboardVersion) {
    const { reviewStatus, clientDownloadEnabled, publishedById } = storyboardVersion;
    return {
      processingStatus: "ready",
      reviewStatus,
      clientDownloadEnabled,
      madeBy: publishedById,
      mayAskTeam: (userId, role) => (role === "editor" || role === "scriptwriter") && publishedById === userId,
      requireInternalReview: false,
      isArchived: target.storyboard?.isArchived ?? false,
    };
  }
  return null;
}

/** Managers; people of the project, what they created or uploaded themselves (FH §9). */
function ownRaw(ctx: PolicyContext, target: Target): Decision {
  const { actor } = ctx;
  if (isManager(actor)) return ALLOW;
  if (actor.kind !== "member" || !target.raw || !inProject(ctx, target)) return deny("role");
  const ownerId = "uploadedBy" in target.raw ? target.raw.uploadedBy : target.raw.createdById;
  return ownerId === actor.userId ? ALLOW : deny("role");
}

/** A PM manages editors, scriptwriters and clients only; other changes are the owner's. */
function manageMember(actor: Actor, target: Target): Decision {
  const member = target.member;
  if (!member) return deny("not_found");
  if (actor.kind !== "member" || !MANAGERS.includes(actor.role)) return deny("role");
  return actor.role === "agency_owner" || PM_MANAGEABLE.has(member.role) ? ALLOW : deny("role");
}

/** Editors and scriptwriters cannot remove a task that is approved, delivered or archived. */
function deleteTask(actor: Actor, target: Target): Decision {
  const task = target.task;
  if (!task) return deny("not_found");
  const closed = RESTRICTED_EDITOR_CATEGORIES.includes(task.category);
  return allowRoles(actor, closed ? MANAGERS : STAFF);
}

/**
 * Managers, or the uploader, unless it has review history or is the current
 * version of an approved or delivered deliverable.
 */
function deleteVersion(actor: Actor, target: Target): Decision {
  const { version, deliverable } = target;
  if (!version || !deliverable) return deny("not_found");
  const own = actor.kind === "member" && version.uploadedBy === actor.userId;
  if (!isManager(actor) && !own) return deny("role");
  const final =
    deliverable.currentVersionId === version.id &&
    (deliverable.status === "approved" || deliverable.delivered);
  return version.hasHistory || final ? deny("state") : ALLOW;
}

/** Managers, or the staff member who created it, while nothing depends on it; else archive. */
function deleteDeliverable(actor: Actor, target: Target): Decision {
  const deliverable = target.deliverable;
  if (!deliverable) return deny("not_found");
  const own = actor.kind === "member" && deliverable.createdById === actor.userId;
  if (!isManager(actor) && !own) return deny("role");
  if (deliverable.hasLedgerEntries) return deny("state", "LEDGER_ENTRIES_EXIST");
  const kept = deliverable.status === "approved" || deliverable.delivered || deliverable.hasHistory;
  return kept ? deny("state") : ALLOW;
}

function download(ctx: PolicyContext, target: Target): Decision {
  const { actor } = ctx;
  // A project file has no review state: whoever sees it may take it.
  if (target.raw) return ALLOW;
  const version = reviewed(ctx, target);
  if (!version) return deny("not_found");
  if (actor.kind === "client" && !version.clientDownloadEnabled) return deny("role");
  if (actor.kind === "guest") {
    const link = ctx.shareLinks.get(actor.shareLinkId);
    // Q8: a guest needs the link's permission and the version's client flag.
    if (!link?.canDownload || !version.clientDownloadEnabled) return deny("link_permission");
  }
  return version.processingStatus === "uploading" ? deny("state") : ALLOW;
}

/** What a link lets its guests do, whoever they are: a ceiling, never a grant (§5.6). */
export function linkPermits(link: Pick<ShareLinkFacts, "mode" | "canComment" | "canApprove">, action: "comment" | "decide"): boolean {
  return link.mode === "review" && (action === "comment" ? link.canComment : link.canApprove);
}

function comment(ctx: PolicyContext, target: Target): Decision {
  const { actor } = ctx;
  if (actor.kind === "guest") {
    const link = ctx.shareLinks.get(actor.shareLinkId);
    // Someone who has not given a name may only view and download.
    if (actor.anonymous || !link || !linkPermits(link, "comment")) return deny("link_permission");
  }
  // A reply inherits its parent's audience (D9); visibility already hid
  // internal threads from clients and guests. Tombstones take no replies.
  // The team reads another company's thread and adds nothing its client would read.
  if (actor.kind === "member" && target.comment?.audience === "client" && otherCompanysNote(target)) {
    return deny("state", "COMMENT_COMPANY_CHANGED");
  }
  return target.comment?.deleted ? deny("state") : ALLOW;
}

function resolve(actor: Actor, target: Target): Decision {
  // Everyone on the team resolves on a script; on a video a scriptwriter does not.
  let allowed = actor.kind === "member" && (actor.role !== "scriptwriter" || (target.script ?? target.storyboard ?? target.canvas) !== undefined);
  // Clients resolve their own comments only; at version level they have no blanket resolve.
  if (actor.kind === "client" && target.comment) allowed = target.comment.authorUserId === actor.userId;
  if (!allowed) return deny("role");
  return target.comment?.deleted ? deny("state") : ALLOW;
}

function requestReview(
  ctx: PolicyContext,
  target: Target,
  command: Extract<VersionReviewCommand, "open_internal_review" | "open_client_review">,
): Decision {
  const { actor } = ctx;
  const version = reviewed(ctx, target);
  if (!version) return deny("not_found");
  const asksTeam = command === "open_internal_review" && actor.kind === "member" && version.mayAskTeam(actor.userId, actor.role);
  if (!isManager(actor) && !asksTeam) return deny("role");
  // Whoever were asked could not open archived work.
  if (version.isArchived) return deny("state", "INVALID_TRANSITION");
  // One open request per version: the version is `in_review`, which the table does not open again.
  if (target.request) return deny("state", "INVALID_TRANSITION");
  const context = {
    processingStatus: version.processingStatus,
    requireInternalReview: version.requireInternalReview,
  };
  const opens = versionReviewMachine.transitions.some(
    (row) =>
      row.from === version.reviewStatus &&
      row.command === command &&
      (row.guard === undefined || row.guard(context, SYSTEM_ACTOR).ok),
  );
  return opens ? ALLOW : deny("state", "INVALID_TRANSITION");
}

function requestCommand(actor: Actor, target: Target, command: "cancel" | "amend_reviewers"): Decision {
  const request = target.request;
  if (!request) return deny("not_found");
  return machineDecision(
    reviewRequestMachine,
    request.status,
    command,
    domainActorFor(actor, { request, task: target.task ?? null }),
  );
}

/** §5.5 #1–#3, §5.6 "Decide" and D10. */
function decide(ctx: PolicyContext, target: Target): Decision {
  const { actor } = ctx;
  const version = reviewed(ctx, target);
  const request: ReviewRequestFacts | undefined = target.request;
  // Like every request action: no open request, nothing to act on.
  if (!version || !request) return deny("not_found");
  // §5.5 #2: editors and scriptwriters never decide, whatever a reviewer row says.
  if (actor.kind === "member" && !isManager(actor)) return deny("role");
  if (actor.kind !== "member" && actor.kind !== "client" && actor.kind !== "guest") return deny("role");

  if (actor.kind === "guest") {
    const link = ctx.shareLinks.get(actor.shareLinkId);
    // The link is a ceiling: it never grants more than the assignment (§5.6).
    // A canvas link shows videos; it is never where one is approved.
    if (!link || link.scopeType === "canvas" || !linkPermits(link, "decide")) return deny("link_permission");
    // Before the seat: whoever only typed an address must not learn that it has one.
    if (!actor.emailVerified) return deny("email_unverified");
  } else if (version.madeBy === actor.userId) {
    return deny("separation_of_duties"); // §5.5 #1
  }

  // Clients and guests decide only at the client stage (D10, A5.1 Q2).
  if (actor.kind !== "member" && request.stage !== "client") return deny("not_assigned_reviewer");
  const seat = findSeat(actor, request);
  if (!seat || seat.state === "ineligible") return deny("not_assigned_reviewer");
  // A closed request answers REQUEST_CLOSED (409) whatever the seat says (§6.6, A6).
  if (request.status !== "open") return deny("state", "REQUEST_CLOSED");
  return seat.state === "pending" ? ALLOW : deny("state", "ALREADY_DECIDED");
}

function taskCommand(actor: Actor, target: Target, command: "deliver" | "reopen" | "archive"): Decision {
  const task = target.task;
  if (!task) return deny("not_found");
  return machineDecision(taskMachine, task.category, command, domainActorFor(actor, { task }));
}

function payoutSettle(ctx: PolicyContext, target: Target): Decision {
  const payout = target.payout;
  if (!payout) return deny("not_found");
  const actor = domainActorFor(ctx.actor, { payoutRequesterId: payout.requesterId });
  if (!actor || !actor.classes.includes("owner")) return deny("role");
  const command = payout.status === "pending" ? "approve" : payout.status === "approved" ? "mark_paid" : null;
  if (command === null) return deny("state", "INVALID_TRANSITION");
  const row = payoutRequestMachine.transitions.find((r) => r.from === payout.status && r.command === command);
  if (!row || !actorMatches(actor, row.actors)) return deny("role");
  const verdict = row.guard?.(
    { requesterId: payout.requesterId, ownerUserIds: ctx.workspace.ownerUserIds },
    actor,
  );
  if (verdict && !verdict.ok) {
    return verdict.reason === "another_owner_must_settle" ? deny("separation_of_duties") : deny("role");
  }
  return ALLOW;
}

/**
 * A user command on a state machine: `role` when no row of that command names
 * one of the actor's classes, `state` when it does but not from this state.
 * Guards that need command input (a reason, for example) run in the domain.
 */
export function machineDecision(
  machine: AnyMachine,
  from: string,
  command: string,
  actor: UserActor | null,
): Decision {
  if (!actor) return deny("role");
  const rows = machine.transitions.filter((row) => row.command === command);
  if (!rows.some((row) => actorMatches(actor, row.actors))) return deny("role");
  return rows.some((row) => row.from === from && actorMatches(actor, row.actors))
    ? ALLOW
    : deny("state", "INVALID_TRANSITION");
}
