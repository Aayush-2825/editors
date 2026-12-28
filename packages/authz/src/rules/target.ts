import type { ResourceRef } from "../actions.js";
import type {
  CanvasPublicationFacts,
  ChannelFacts,
  MessageFacts,
  CommentFacts,
  ContainerFacts,
  DeletedFacts,
  DeliverableFacts,
  MemberFacts,
  PayoutRequestFacts,
  PolicyContext,
  ProjectFacts,
  ProjectFileFacts,
  RawFolderFacts,
  ReviewRequestFacts,
  ScriptFacts,
  ScriptVersionFacts,
  ShareLinkFacts,
  StoryboardFacts,
  StoryboardVersionFacts,
  TaskFacts,
  VersionFacts,
} from "../policy-context.js";

/**
 * A resource with the rows above it (comment → version → deliverable → project, comment → task → project,
 * comment → script version → script → project, or comment → board version → board → project;
 * a script may have no project).
 * `request` is the open request of a version, or the request itself.
 */
export interface Target {
  readonly ref: ResourceRef;
  readonly project?: ProjectFacts;
  readonly task?: TaskFacts;
  readonly deliverable?: DeliverableFacts;
  readonly version?: VersionFacts;
  readonly script?: ScriptFacts;
  readonly scriptVersion?: ScriptVersionFacts;
  readonly storyboard?: StoryboardFacts;
  readonly storyboardVersion?: StoryboardVersionFacts;
  /** Set for the live canvas and for its publications, with the project. */
  readonly canvas?: true;
  readonly canvasPublication?: CanvasPublicationFacts;
  /** Set for a channel and its messages, with the channel's project. */
  readonly channel?: ChannelFacts;
  readonly message?: MessageFacts;
  readonly request?: ReviewRequestFacts;
  readonly comment?: CommentFacts;
  readonly shareLink?: ShareLinkFacts;
  readonly payout?: PayoutRequestFacts;
  readonly member?: MemberFacts;
  readonly container?: ContainerFacts;
  /** A raw folder or file. Its project's id is a fact of its own. */
  readonly raw?: RawFolderFacts | ProjectFileFacts;
  readonly deleted?: DeletedFacts;
}

/** Resolves the chain; `null` when any row of it is missing (`not_found`). */
export function resolveTarget(ctx: PolicyContext, ref: ResourceRef): Target | null {
  switch (ref.kind) {
    case "project": {
      const project = ctx.projects.get(ref.id);
      return project ? { ref, project } : null;
    }
    case "task":
      return taskChain(ctx, ref, ref.id);
    case "deliverable":
      return deliverableChain(ctx, ref, ref.id);
    case "version":
      return versionChain(ctx, ref, ref.id);
    case "comment": {
      const comment = ctx.comments.get(ref.id);
      const chain = comment && commentChain(ctx, ref, comment);
      return comment && chain ? { ...chain, comment } : null;
    }
    case "review_request": {
      const request = ctx.reviewRequests.get(ref.id);
      const chain =
        request &&
        (request.versionId !== null
          ? versionChain(ctx, ref, request.versionId)
          : request.storyboardVersionId
            ? storyboardVersionChain(ctx, ref, request.storyboardVersionId)
            : scriptVersionChain(ctx, ref, request.scriptVersionId ?? ""));
      return request && chain ? { ...chain, request } : null;
    }
    case "share_link": {
      const shareLink = ctx.shareLinks.get(ref.id);
      if (!shareLink) return null;
      if (shareLink.deliverableId !== null) {
        const chain = deliverableChain(ctx, ref, shareLink.deliverableId);
        return chain ? { ...chain, shareLink } : null;
      }
      if (shareLink.scriptId) {
        const chain = scriptChain(ctx, ref, shareLink.scriptId);
        return chain ? { ...chain, shareLink } : null;
      }
      if (shareLink.storyboardId) {
        const chain = storyboardChain(ctx, ref, shareLink.storyboardId);
        return chain ? { ...chain, shareLink } : null;
      }
      if (shareLink.canvasProjectId) {
        const chain = canvasChain(ctx, ref, shareLink.canvasProjectId);
        return chain ? { ...chain, shareLink } : null;
      }
      const project = shareLink.projectId !== null ? ctx.projects.get(shareLink.projectId) : undefined;
      return project ? { ref, project, shareLink } : null;
    }
    case "member": {
      const member = ctx.members.get(ref.id);
      return member ? { ref, member } : null;
    }
    case "project_container": {
      const container = ctx.containers.get(ref.id);
      return container ? { ref, container } : null;
    }
    case "raw_folder":
    case "project_file": {
      const raw = ref.kind === "raw_folder" ? ctx.rawFolders.get(ref.id) : ctx.projectFiles.get(ref.id);
      return raw ? { ref, raw } : null;
    }
    case "deleted_item": {
      const deleted = ctx.deleted.get(ref.id);
      return deleted ? { ref, deleted } : null;
    }
    case "script":
      return scriptChain(ctx, ref, ref.id);
    case "script_version":
      return scriptVersionChain(ctx, ref, ref.id);
    case "storyboard":
      return storyboardChain(ctx, ref, ref.id);
    case "storyboard_version":
      return storyboardVersionChain(ctx, ref, ref.id);
    case "canvas":
      return canvasChain(ctx, ref, ref.id);
    case "canvas_publication":
      return publicationChain(ctx, ref, ref.id);
    case "channel":
      return channelChain(ctx, ref, ref.id);
    case "message": {
      const message = ctx.messages.get(ref.id);
      const chain = message && channelChain(ctx, ref, message.channelId);
      return message && chain ? { ...chain, message } : null;
    }
    case "own_view":
    case "workspace":
      return ref.id === ctx.workspace.id ? { ref } : null;
    case "payout_request": {
      const payout = ctx.payoutRequests.get(ref.id);
      return payout ? { ref, payout } : null;
    }
  }
}

function commentChain(ctx: PolicyContext, ref: ResourceRef, comment: CommentFacts): Target | null {
  if (comment.versionId !== null) return versionChain(ctx, ref, comment.versionId);
  if (comment.scriptVersionId) return scriptVersionChain(ctx, ref, comment.scriptVersionId);
  if (comment.scriptId) return scriptChain(ctx, ref, comment.scriptId);
  if (comment.storyboardVersionId) return storyboardVersionChain(ctx, ref, comment.storyboardVersionId);
  if (comment.storyboardId) return storyboardChain(ctx, ref, comment.storyboardId);
  if (comment.canvasPublicationId) return publicationChain(ctx, ref, comment.canvasPublicationId);
  if (comment.canvasProjectId) return canvasChain(ctx, ref, comment.canvasProjectId);
  return taskChain(ctx, ref, comment.taskId ?? "");
}

/** The loader leaves out a script whose project is deleted, so one without its project here is a mistake: not found. */
function scriptChain(ctx: PolicyContext, ref: ResourceRef, scriptId: string): Target | null {
  const script = ctx.scripts.get(scriptId);
  if (!script) return null;
  if (script.projectId === null) return { ref, script };
  const project = ctx.projects.get(script.projectId);
  return project ? { ref, project, script } : null;
}

function scriptVersionChain(ctx: PolicyContext, ref: ResourceRef, versionId: string): Target | null {
  const scriptVersion = ctx.scriptVersions.get(versionId);
  const chain = scriptVersion && scriptChain(ctx, ref, scriptVersion.scriptId);
  if (!scriptVersion || !chain) return null;
  const request = ctx.openRequestByVersion.get(scriptVersion.id);
  return request ? { ...chain, scriptVersion, request } : { ...chain, scriptVersion };
}

function storyboardChain(ctx: PolicyContext, ref: ResourceRef, storyboardId: string): Target | null {
  const storyboard = ctx.storyboards.get(storyboardId);
  const project = storyboard && ctx.projects.get(storyboard.projectId);
  return storyboard && project ? { ref, project, storyboard } : null;
}

function storyboardVersionChain(ctx: PolicyContext, ref: ResourceRef, versionId: string): Target | null {
  const storyboardVersion = ctx.storyboardVersions.get(versionId);
  const chain = storyboardVersion && storyboardChain(ctx, ref, storyboardVersion.storyboardId);
  if (!storyboardVersion || !chain) return null;
  const request = ctx.openRequestByVersion.get(storyboardVersion.id);
  return request ? { ...chain, storyboardVersion, request } : { ...chain, storyboardVersion };
}

function channelChain(ctx: PolicyContext, ref: ResourceRef, channelId: string): Target | null {
  const channel = ctx.channels.get(channelId);
  if (!channel) return null;
  if (channel.projectId === null) return { ref, channel };
  const project = ctx.projects.get(channel.projectId);
  return project ? { ref, project, channel } : null;
}

function canvasChain(ctx: PolicyContext, ref: ResourceRef, projectId: string): Target | null {
  const project = ctx.projects.get(projectId);
  return project ? { ref, project, canvas: true } : null;
}

function publicationChain(ctx: PolicyContext, ref: ResourceRef, publicationId: string): Target | null {
  const canvasPublication = ctx.canvasPublications.get(publicationId);
  const chain = canvasPublication && canvasChain(ctx, ref, canvasPublication.projectId);
  return canvasPublication && chain ? { ...chain, canvasPublication } : null;
}

function taskChain(ctx: PolicyContext, ref: ResourceRef, taskId: string): Target | null {
  const task = ctx.tasks.get(taskId);
  const project = task && ctx.projects.get(task.projectId);
  return task && project ? { ref, task, project } : null;
}

function deliverableChain(ctx: PolicyContext, ref: ResourceRef, deliverableId: string): Target | null {
  const deliverable = ctx.deliverables.get(deliverableId);
  const project = deliverable && ctx.projects.get(deliverable.projectId);
  if (!deliverable || !project) return null;
  const task = deliverable.taskId !== null ? ctx.tasks.get(deliverable.taskId) : undefined;
  return task ? { ref, project, deliverable, task } : { ref, project, deliverable };
}

function versionChain(ctx: PolicyContext, ref: ResourceRef, versionId: string): Target | null {
  const version = ctx.versions.get(versionId);
  const chain = version && deliverableChain(ctx, ref, version.deliverableId);
  if (!version || !chain) return null;
  const request = ctx.openRequestByVersion.get(version.id);
  return request ? { ...chain, version, request } : { ...chain, version };
}
