import { ALLOW, deny, type Decision } from "../actions.js";
import { isManager, type ClientActor, type GuestActor, type MemberActor } from "../actor.js";
import type { ChannelFacts, DeletedFacts, DeliverableFacts, PolicyContext, ScriptFacts, ShareLinkFacts } from "../policy-context.js";
import type { Target } from "./target.js";

/**
 * May the actor see this resource at all? Runs before any action rule, so a
 * resource the actor may not see answers 404 whatever the action.
 *
 * - Platform admins see no tenant resource (D17).
 * - Owners and PMs see the whole workspace; editors and scriptwriters see the
 *   projects they belong to (§5.6 "assigned project").
 * - Clients see granted projects of their own client, and only client-visible
 *   versions and client-audience comments (Invariant 13, §5.9).
 * - Guests see what is in their active link's scope, with the client rules.
 * - A container is seen only by who has work below it (FH §3): an assigned
 *   project for staff, client-visible work for a client. A task alone shows none.
 *   A hidden one is `not_found`, the answer for an unknown id: no hint.
 * - Raw footage is for staff only (FH §9): everything in a project they are
 *   assigned to; with only a task there, what is assigned to them and below it.
 *   Hidden is `not_found` here too.
 * - A note is read outside the team only by the company its project was of when it was
 *   written (`companyReads`): a project that moves takes none of the old company's talk along.
 * - A script is seen by who its own `visibility` names (SCRIPTS-V2 §3). A client or
 *   guest sees only its published, client-visible versions, never the script: every
 *   other answer is `not_found`, so none tells that there is one.
 * - A board is for the people of its project; a task there does not open it. A
 *   client or guest sees only its published, client-visible versions (§3), and
 *   every other answer is `not_found` for them too.
 */
export function visibility(ctx: PolicyContext, target: Target): Decision {
  const { actor } = ctx;
  switch (actor.kind) {
    case "system":
      // System commands skip user authorization (§5.1); asking here is a bug.
      return deny("role");
    case "platform_admin":
      return deny("not_member");
    default:
      break;
  }
  if (actor.workspaceId !== ctx.workspace.id) return deny("not_found");
  if (target.version?.processingStatus === "trashed") return deny("not_found");

  // Recently deleted is the team's: managers, and staff with a way into the item.
  if (target.deleted) return deletedVisibility(ctx, target.deleted);

  // Members and clients know their workspace exists; what they may do there is a role rule.
  if (target.ref.kind === "workspace" || target.ref.kind === "own_view") return actor.kind === "guest" ? deny("visibility") : ALLOW;

  switch (actor.kind) {
    case "member":
      return memberVisibility(ctx, actor, target);
    case "client":
      return clientVisibility(ctx, actor, target);
    case "guest":
      return guestVisibility(ctx, actor, target);
  }
}

/**
 * Staff see a deleted item while they are on its project, or hold the task of the
 * video; a raw item deleted by someone with only a task there stays theirs.
 */
function deletedVisibility(ctx: PolicyContext, item: DeletedFacts): Decision {
  const { actor } = ctx;
  if (actor.kind !== "member") return deny("not_found");
  if (isManager(actor) || ctx.memberProjectIds === null) return ALLOW;
  if (item.projectId === null) return deny("not_found");
  if (ctx.memberProjectIds.has(item.projectId)) return ALLOW;
  if (item.taskId !== null && ctx.assignedTaskIds.has(item.taskId)) return ALLOW;
  const ownRaw = (item.kind === "project_file" || item.kind === "raw_folder") && item.deletedById === actor.userId;
  return ownRaw && ctx.taskProjectIds.has(item.projectId) ? ALLOW : deny("not_found");
}

function memberVisibility(ctx: PolicyContext, actor: MemberActor, target: Target): Decision {
  // Staff know who is in their workspace; who may change them is a role rule.
  if (target.member) return ALLOW;
  if (target.payout) {
    if (isManager(actor)) return ALLOW;
    return actor.role === "editor" && target.payout.requesterId === actor.userId
      ? ALLOW
      : deny("visibility");
  }
  // Before the managers' pass: a direct message is its members' alone. `channelVisibleTo` is this for lists.
  if (target.channel) return seesChannel(ctx, actor, target.channel) ? ALLOW : deny("not_found");
  if (isManager(actor) || ctx.memberProjectIds === null) return ALLOW;
  if (target.script) return seesScript(ctx, actor, target.script) ? ALLOW : deny("not_found");
  // A board is a picture of the whole project: a task there does not open it.
  if (target.canvas) return ctx.memberProjectIds.has(target.project?.id ?? "") ? ALLOW : deny("not_found");
  if (target.storyboard) return ctx.memberProjectIds.has(target.storyboard.projectId) ? ALLOW : deny("not_found");
  if (target.raw) {
    const { projectId, assigned } = target.raw;
    if (ctx.memberProjectIds.has(projectId)) return ALLOW;
    // Without the task the assignment is inert: the project comes first.
    return assigned && ctx.taskProjectIds.has(projectId) ? ALLOW : deny("not_found");
  }
  if (target.container) return target.container.leadsToWork ? ALLOW : deny("not_found");
  if (target.project && ctx.memberProjectIds.has(target.project.id)) return ALLOW;
  return taskScoped(ctx, target) ? ALLOW : deny("not_member");
}

function seesChannel(ctx: PolicyContext, actor: MemberActor, channel: ChannelFacts): boolean {
  if (channel.kind === "dm") return channel.isMember;
  if (channel.kind === "workspace" || isManager(actor) || ctx.memberProjectIds === null) return true;
  const projectId = channel.projectId ?? "";
  // A task there opens the team's channel and not the one with the client.
  return ctx.memberProjectIds.has(projectId) || (channel.kind === "project" && ctx.taskProjectIds.has(projectId));
}

/** An editor or scriptwriter. `scriptViewCondition` is the same rule for lists. */
function seesScript(ctx: PolicyContext, actor: MemberActor, script: ScriptFacts): boolean {
  if (script.createdById === actor.userId) return true;
  switch (script.visibility) {
    case "workspace":
      return true;
    // Assigned to the project: a task there does not open it.
    case "project":
      return script.projectId !== null && (ctx.memberProjectIds?.has(script.projectId) ?? false);
    case "restricted":
      return script.isMember;
  }
}

/** What of a script anyone outside may see; whether it reached them at all is the caller's question. */
function outsideScriptVisibility({ ref, script, scriptVersion, request, comment }: Target): Decision {
  const shown =
    script !== undefined &&
    !script.isArchived &&
    scriptVersion !== undefined &&
    scriptVersion.published &&
    scriptVersion.isClientVisible &&
    (ref.kind !== "review_request" || request?.stage === "client") &&
    (comment === undefined || comment.audience === "client");
  return shown ? ALLOW : deny("not_found");
}

/** The same of a board: a published, client-visible version of one that is on the table. */
function outsideStoryboardVisibility({ ref, storyboard, storyboardVersion, request, comment }: Target): Decision {
  const shown =
    storyboard !== undefined &&
    !storyboard.isArchived &&
    storyboardVersion !== undefined &&
    storyboardVersion.isClientVisible &&
    (ref.kind !== "review_request" || request?.stage === "client") &&
    (comment === undefined || comment.audience === "client");
  return shown ? ALLOW : deny("not_found");
}

/**
 * An editor or scriptwriter assigned a task, without project membership,
 * sees that task's project (the project itself, not its other content), the
 * task and its comments, and the deliverables under it with their versions,
 * requests and comments. Share links are visible when they share one of those deliverables.
 */
function taskScoped(ctx: PolicyContext, target: Target): boolean {
  switch (target.ref.kind) {
    case "project":
      return target.project !== undefined && ctx.taskProjectIds.has(target.project.id);
    case "task":
      return target.task !== undefined && ctx.assignedTaskIds.has(target.task.id);
    default: {
      const taskId = target.deliverable?.taskId ?? target.comment?.taskId ?? null;
      return taskId !== null && ctx.assignedTaskIds.has(taskId);
    }
  }
}

/**
 * May a reader of this company, outside the team, read a note of that one? A note written while
 * the project had no company is for whoever sees what it is on.
 */
export const companyReads = (noteClientId: string | null | undefined, readerClientId: string | null): boolean =>
  !noteClientId || noteClientId === readerClientId;

function clientVisibility(ctx: PolicyContext, actor: ClientActor, target: Target): Decision {
  const kind = target.ref.kind;
  if (target.raw) return deny("not_found");
  if (target.comment && !companyReads(target.comment.clientId, actor.clientId)) return deny("not_found");
  // Client Chat alone, made for their own company, of a project granted to them and still of that
  // company. Nothing else exists for them.
  if (target.channel) {
    const { project } = target;
    const theirs = target.channel.kind === "client" && target.channel.clientId === actor.clientId && project !== undefined && project.clientId === actor.clientId;
    return theirs && (ctx.memberProjectIds?.has(project.id) ?? false) ? ALLOW : deny("not_found");
  }
  if (kind === "task" || kind === "payout_request" || kind === "share_link" || kind === "member") {
    return deny("visibility");
  }
  if (target.canvas) {
    const { project } = target;
    const granted = project !== undefined && (ctx.memberProjectIds?.has(project.id) ?? false);
    if (!granted || (project.clientId !== null && project.clientId !== actor.clientId)) return deny("not_found");
    return outsideCanvasVisibility(target, actor.clientId);
  }
  if (target.storyboard) {
    const { project } = target;
    const granted = project !== undefined && (ctx.memberProjectIds?.has(project.id) ?? false);
    if (!granted || (project.clientId !== null && project.clientId !== actor.clientId)) return deny("not_found");
    return outsideStoryboardVisibility(target);
  }
  if (target.script) {
    const { project } = target;
    const granted = project !== undefined && (ctx.memberProjectIds?.has(project.id) ?? false);
    if (!granted || (project.clientId !== null && project.clientId !== actor.clientId)) return deny("not_found");
    return outsideScriptVisibility(target);
  }
  if (target.container) {
    const own = target.container.clientId === actor.clientId;
    return own && target.container.leadsToWork ? ALLOW : deny("not_found");
  }
  const { project } = target;
  if (!project || ctx.memberProjectIds === null || !ctx.memberProjectIds.has(project.id)) {
    return deny("not_member");
  }
  if (project.clientId !== null && project.clientId !== actor.clientId) return deny("not_member");
  return clientContentVisibility(target);
}

function guestVisibility(ctx: PolicyContext, actor: GuestActor, target: Target): Decision {
  const link = ctx.shareLinks.get(actor.shareLinkId);
  if (!link || link.status !== "active") return deny("not_found");
  const kind = target.ref.kind;
  if (kind === "task" || kind === "payout_request" || kind === "member") return deny("visibility");
  if (kind === "project_container" || target.raw || target.channel) return deny("not_found");
  if (kind === "share_link") return target.shareLink?.id === link.id ? ALLOW : deny("not_found");
  // A link has no company of its own: it reads the talk of the one the project is of now.
  if (target.comment && !companyReads(target.comment.clientId, target.project?.clientId ?? null)) return deny("not_found");
  if (target.canvas) {
    return link.scopeType === "canvas" && link.canvasProjectId === target.project?.id ? outsideCanvasVisibility(target, target.project?.clientId ?? null) : deny("not_found");
  }
  if (target.script) {
    return link.scopeType === "script" && link.scriptId === target.script.id ? outsideScriptVisibility(target) : deny("not_found");
  }
  if (target.storyboard) {
    return link.scopeType === "storyboard" && link.storyboardId === target.storyboard.id ? outsideStoryboardVisibility(target) : deny("not_found");
  }
  if (kind === "project") {
    return target.project && link.projectId === target.project.id ? ALLOW : deny("visibility");
  }
  if (!target.deliverable || !inLinkScope(link, target.deliverable)) return deny("visibility");
  // Of a video on a canvas, the version that was published and no other.
  if (link.scopeType === "canvas" && target.version && !link.canvasItems?.has(target.version.id)) return deny("visibility");
  return clientContentVisibility(target);
}

/**
 * Outside the team there is only the publication the canvas shows now, and never the live board.
 * `company` is the reader's: a publication made for another one is not there, whatever else holds.
 */
function outsideCanvasVisibility({ canvasPublication, comment }: Target, company: string | null): Decision {
  const shown =
    canvasPublication?.isCurrent === true && canvasPublication.clientId === company && (comment === undefined || comment.audience === "client");
  return shown ? ALLOW : deny("not_found");
}

/** The client-visible slice of a deliverable, version, request or comment. */
function clientContentVisibility(target: Target): Decision {
  // Archived work is off the table for them, with everything on it (B6-PLAN Q4).
  if (target.deliverable?.isArchived) return deny("visibility");
  if (target.deliverable && !target.deliverable.hasClientVisibleVersion) return deny("visibility");
  if (target.version && !target.version.isClientVisible) return deny("visibility");
  if (target.ref.kind === "review_request" && target.request?.stage !== "client") {
    return deny("visibility");
  }
  // A comment on a task is the team's, whatever its row says.
  if (target.comment && (target.comment.audience !== "client" || target.comment.versionId === null)) {
    return deny("visibility");
  }
  return ALLOW;
}

/** Is a deliverable inside a share link's scope (deliverable, folder or project)? */
export function inLinkScope(
  link: Pick<ShareLinkFacts, "scopeType" | "deliverableId" | "projectId" | "folderName" | "canvasItems">,
  deliverable: Pick<DeliverableFacts, "id" | "projectId" | "folderName">,
): boolean {
  switch (link.scopeType) {
    case "deliverable":
      return link.deliverableId === deliverable.id;
    case "project":
      return link.projectId === deliverable.projectId;
    case "folder":
      return link.projectId === deliverable.projectId && link.folderName === deliverable.folderName;
    // A script's or board's link opens that one and no video.
    case "script":
    case "storyboard":
      return false;
    // What the current publication shows, and nothing else of the project.
    case "canvas":
      return link.canvasItems?.has(deliverable.id) ?? false;
  }
}
