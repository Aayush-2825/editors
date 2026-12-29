/**
 * Visibility (§5.6 "assigned project" and task scope) as query conditions, for
 * lists that page or count in SQL: authorize the list itself first, then filter
 * by this. A list built this way holds exactly the rows `view` allows one at a
 * time. The `visible*` conditions are for staff and match nothing for clients.
 */
import type { ResourceRef } from "../actions.js";
import { resolveTarget } from "../rules/target.js";
import {
  and,
  assignedRaw,
  comments,
  deliverableProjectOpenToClient,
  deliverables,
  eq,
  shownToClients,
  inArray,
  inLiveProject,
  isNotNull,
  isNull,
  not,
  or,
  projectHasClientVisibleWork,
  projectFiles,
  projects,
  publishedScriptVersion,
  rawFolders,
  reviewRequests,
  scriptProjectOpenToClient,
  storyboardProjectOpenToClient,
  storyboards,
  storyboardVersions,
  scripts,
  scriptSharedWith,
  scriptVersions,
  tasks,
  versions,
  type RawCondition,
} from "@repo/db";
import type { PolicyContext } from "../policy-context.js";
import { among, anyOf } from "./conditions.js";

/** The projects a member may see; `null` is every project (owners and PMs). */
export function visibleProjectIds(ctx: PolicyContext): string[] | null {
  if (ctx.actor.kind !== "member") return [];
  if (ctx.memberProjectIds === null) return null;
  return [...new Set([...ctx.memberProjectIds, ...ctx.taskProjectIds])];
}

/**
 * A `projects` condition: those that give the actor a place in Tree A (FH §3).
 * `undefined` is every project (owners and PMs).
 *
 * For staff these are the projects they are assigned to, NOT `visibleProjectIds`:
 * that one also holds the projects of their tasks, and a task shows no container.
 * For a client: granted projects of their own client with work they can open.
 */
export function placedProjectCondition(ctx: Pick<PolicyContext, "actor" | "memberProjectIds">) {
  const none = inArray(projects.id, []);
  if (ctx.actor.kind === "member") {
    // `undefined` says "a manager" to its callers, which leave deleted projects out themselves.
    return ctx.memberProjectIds === null
      ? undefined
      : and(isNull(projects.deletedAt), among(projects.id, [...ctx.memberProjectIds]) ?? none)!;
  }
  if (ctx.actor.kind !== "client") return none;
  return and(
    among(projects.id, [...(ctx.memberProjectIds ?? [])]) ?? none,
    eq(projects.clientId, ctx.actor.clientId),
    projectHasClientVisibleWork(),
  )!;
}

/** Does this project give a staff member a place in Tree A? The same rule for one project. */
export function hasPlaceInTree(ctx: PolicyContext, projectId: string): boolean {
  if (ctx.actor.kind !== "member") return false;
  return ctx.memberProjectIds === null || ctx.memberProjectIds.has(projectId);
}

/**
 * The raw folders and files of this project that the actor sees (FH §9), as a
 * condition on each table; `undefined` is all of them. It also asks for the
 * project: an assignment in a project the actor lost opens nothing.
 */
export function visibleRawCondition(ctx: PolicyContext, projectId: string): RawCondition | undefined {
  const { actor } = ctx;
  if (hasPlaceInTree(ctx, projectId)) return undefined;
  if (actor.kind === "member" && ctx.taskProjectIds.has(projectId)) return assignedRaw(ctx.workspace.id, actor.userId);
  return { folders: inArray(rawFolders.id, []), files: inArray(projectFiles.id, []) };
}

/** A `tasks` condition: those of live projects the actor may see. */
export function visibleTaskCondition(ctx: PolicyContext) {
  const none = inArray(tasks.id, []);
  if (ctx.actor.kind !== "member") return none;
  const live = inLiveProject(tasks.projectId);
  if (ctx.memberProjectIds === null) return live;
  return and(live, anyOf(among(tasks.projectId, [...ctx.memberProjectIds]), among(tasks.id, [...ctx.assignedTaskIds])) ?? none)!;
}

/** A `deliverables` condition: the live ones, of live projects, that the actor may see. */
export function visibleDeliverableCondition(ctx: PolicyContext) {
  const none = inArray(deliverables.id, []);
  if (ctx.actor.kind !== "member") return none;
  const live = and(isNull(deliverables.deletedAt), inLiveProject(deliverables.projectId))!;
  if (ctx.memberProjectIds === null) return live;
  return and(
    live,
    anyOf(among(deliverables.projectId, [...ctx.memberProjectIds]), among(deliverables.taskId, [...ctx.assignedTaskIds])) ?? none,
  )!;
}

/**
 * A `scripts` condition: the live ones, of live projects or of none, that the actor may
 * see (SCRIPTS-V2 §3). Archived ones are in it. The same rule as `seesScript`.
 */
export function scriptViewCondition(ctx: PolicyContext) {
  const { actor } = ctx;
  // No epoch: they are no longer a member, and what they wrote is closed to them too.
  if (actor.kind !== "member" || ctx.workspace.currentEpoch === null) return inArray(scripts.id, []);
  const live = and(isNull(scripts.deletedAt), inLiveProject(scripts.projectId))!;
  if (ctx.memberProjectIds === null) return live;
  return and(
    live,
    anyOf(
      eq(scripts.createdByUserId, actor.userId),
      eq(scripts.visibility, "workspace"),
      and(eq(scripts.visibility, "project"), among(scripts.projectId, [...ctx.memberProjectIds]) ?? inArray(scripts.id, [])),
      and(eq(scripts.visibility, "restricted"), scriptSharedWith(actor.userId)),
    ),
  )!;
}

/**
 * A `storyboards` condition: the live boards of live projects that the actor may see. Archived
 * ones are in it. The same rule as `view` on a `storyboard`.
 */
export function storyboardViewCondition(ctx: PolicyContext) {
  const { actor } = ctx;
  if (actor.kind !== "member" || ctx.workspace.currentEpoch === null) return inArray(storyboards.id, []);
  const live = and(isNull(storyboards.deletedAt), inLiveProject(storyboards.projectId))!;
  if (ctx.memberProjectIds === null) return live;
  return and(live, among(storyboards.projectId, [...ctx.memberProjectIds]) ?? inArray(storyboards.id, []))!;
}

/** The same for reviews of boards, for a query that joins `storyboard_versions` and `storyboards`. */
export function visibleStoryboardRequestCondition(ctx: PolicyContext) {
  const aBoard = isNotNull(reviewRequests.storyboardVersionId);
  if (ctx.actor.kind !== "client") return and(aBoard, storyboardViewCondition(ctx))!;
  return and(aBoard, clientStoryboardVersionCondition(ctx), eq(reviewRequests.stage, "client"))!;
}

/** The versions of boards a client may open, for a query that joins `storyboard_versions` and `storyboards`. */
export function clientStoryboardVersionCondition(ctx: PolicyContext) {
  const { actor } = ctx;
  if (actor.kind !== "client") return inArray(storyboards.id, []);
  return and(
    among(storyboards.projectId, [...(ctx.memberProjectIds ?? [])]) ?? inArray(storyboards.id, []),
    storyboardProjectOpenToClient(actor.clientId),
    isNull(storyboards.deletedAt),
    isNull(storyboards.archivedAt),
    eq(storyboardVersions.isClientVisible, true),
  )!;
}

/**
 * The review requests the actor sees, for a query that joins `versions` and
 * `deliverables`: `view` on a `review_request`, for staff and for clients. The join
 * leaves out the reviews of scripts, which have `visibleScriptRequestCondition`.
 */
export function visibleRequestCondition(ctx: PolicyContext) {
  const kept = not(eq(versions.processingStatus, "trashed"));
  if (ctx.actor.kind !== "client") return and(kept, visibleDeliverableCondition(ctx))!;
  return and(kept, clientDeliverableCondition(ctx), eq(versions.isClientVisible, true), eq(reviewRequests.stage, "client"))!;
}

/**
 * The same for reviews of scripts, for a query that joins `script_versions` and `scripts`,
 * and safe beside a left join: a video's request is never in it.
 */
export function visibleScriptRequestCondition(ctx: PolicyContext) {
  const aScript = isNotNull(reviewRequests.scriptVersionId);
  if (ctx.actor.kind !== "client") return and(aScript, scriptViewCondition(ctx))!;
  return and(aScript, clientScriptVersionCondition(ctx), eq(reviewRequests.stage, "client"))!;
}

/**
 * The versions of scripts a client may open, for a query that joins `script_versions` and
 * `scripts`: `view` on a `script_version`, which staff ask through `scriptViewCondition`.
 */
export function clientScriptVersionCondition(ctx: PolicyContext) {
  const { actor } = ctx;
  if (actor.kind !== "client") return inArray(scripts.id, []);
  return and(
    among(scripts.projectId, [...(ctx.memberProjectIds ?? [])]) ?? inArray(scripts.id, []),
    scriptProjectOpenToClient(actor.clientId),
    isNull(scripts.deletedAt),
    isNull(scripts.archivedAt),
    publishedScriptVersion(),
    eq(scriptVersions.isClientVisible, true),
  )!;
}

/**
 * A `deliverables` condition for a client: in a granted project of their own
 * client, on the table and with a version they may see (Invariant 13).
 */
export function clientDeliverableCondition(ctx: PolicyContext) {
  const none = inArray(deliverables.id, []);
  if (ctx.actor.kind !== "client") return none;
  return and(
    among(deliverables.projectId, [...(ctx.memberProjectIds ?? [])]) ?? none,
    deliverableProjectOpenToClient(ctx.actor.clientId),
    isNull(deliverables.deletedAt),
    shownToClients(),
  )!;
}

/**
 * A `comments` condition for a list about `subject` read outside the team: the notes written for
 * the reader's company (`companyReads`). Nothing for a member, who reads them all.
 */
export function outsideCommentCondition(ctx: PolicyContext, subject: ResourceRef) {
  const { actor } = ctx;
  if (actor.kind === "member") return undefined;
  const reader = actor.kind === "client" ? actor.clientId : (resolveTarget(ctx, subject)?.project?.clientId ?? null);
  return or(isNull(comments.clientId), reader === null ? undefined : eq(comments.clientId, reader));
}
