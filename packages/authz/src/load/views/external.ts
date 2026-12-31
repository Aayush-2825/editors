/**
 * Client and guest projections (§5.9, Invariant 12). Each field is picked by
 * name: never spread a database row into a view here.
 */
import type { PolicyContext } from "../../policy-context.js";
import { resolveTarget } from "../../rules/target.js";
import { companyReads } from "../../rules/visibility.js";
import type { ViewData } from "../view-data.js";
import { commentContent, iso, perm, person, visible, type RequestRow } from "./common.js";
import type {
  ClientCommentView,
  ClientDeliverableView,
  ClientProjectView,
  ClientReviewRequestView,
  ClientReviewStatus,
  ClientScriptCommentView,
  ClientScriptVersionView,
  ClientStoryboardCommentView,
  ClientStoryboardFrameView,
  ClientStoryboardVersionView,
  FrameImageView,
  ClientVersionView,
  GuestProjectView,
} from "./types.js";

function requestBody(data: ViewData, request: RequestRow, versionId: string): Omit<ClientReviewRequestView, "_perm"> {
  return {
    id: request.id,
    versionId,
    stage: "client",
    status: request.status,
    message: request.message,
    dueAt: iso(request.dueAt),
    requestedBy: person(data, request.requestedBy),
  };
}

/**
 * A request is read by the company it was asked of, and by no other the project moves to
 * afterwards. A guest has no company of their own: theirs is the one the project is of now.
 */
function ofViewersCompany(ctx: PolicyContext, request: RequestRow): boolean {
  const viewer = ctx.actor.kind === "client" ? ctx.actor.clientId : (ctx.projects.get(request.projectId)?.clientId ?? null);
  return (request.clientId ?? null) === viewer;
}

/**
 * Only the client stage is visible outside: what an internal review is doing,
 * including changes it asked for, reads as `in_preparation`.
 */
function clientStatus(
  ctx: PolicyContext,
  data: ViewData,
  version: Pick<NonNullable<ReturnType<ViewData["versions"]["get"]>>, "id" | "reviewStatus">,
  delivered: boolean,
): ClientReviewStatus {
  if (version.reviewStatus === "approved") return delivered ? "delivered" : "approved";
  const atClientStage = (status: "open" | "changes_requested") =>
    [...data.requests.values()].some(
      (r) => (r.versionId ?? r.scriptVersionId ?? r.storyboardVersionId) === version.id && r.stage === "client" && r.status === status && ofViewersCompany(ctx, r),
    );
  if (version.reviewStatus === "in_review" && atClientStage("open")) return "awaiting_review";
  if (version.reviewStatus === "changes_requested" && atClientStage("changes_requested")) {
    return "changes_requested";
  }
  return "in_preparation";
}

/** Internal-stage requests are invisible to clients and guests (§5.6). `id` is a version of a video or of a script. */
function openRequestOf(ctx: PolicyContext, data: ViewData, id: string): ClientScriptVersionView["openRequest"] {
  const open = [...data.requests.values()].find((r) => (r.versionId ?? r.scriptVersionId ?? r.storyboardVersionId) === id && r.status === "open" && r.stage === "client" && ofViewersCompany(ctx, r));
  return open ? requestBody(data, open, id) : null;
}

/** A mention node anywhere in a stored text. */
function namesSomeone(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const { type, content } = node as { type?: unknown; content?: unknown };
  return type === "mention" || (Array.isArray(content) && content.some(namesSomeone));
}

/**
 * Outside the team a mention is a name and no id: the ids leave the list, and the text is
 * the words as written. The text is asked too: a deleted account takes its row, not its node.
 */
function outsideContent(said: ReturnType<typeof commentContent>) {
  const mentions = said.mentions?.map(({ name }) => ({ name }));
  if (!mentions && !namesSomeone(said.body)) return { ...said, mentions };
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: said.plainText }] }] };
  return { ...said, body, mentions };
}

/** Of the replies loaded, those this reader is given: a client's own company, a guest's the project's. */
function repliesShown(ctx: PolicyContext, data: ViewData, id: string): number {
  const reader =
    ctx.actor.kind === "client" ? ctx.actor.clientId : (resolveTarget(ctx, { kind: "comment", id })?.project?.clientId ?? null);
  return [...data.comments.values()].filter(
    (c) => c.parentId === id && c.audience === "client" && c.deletedAt === null && companyReads(c.clientId, reader),
  ).length;
}

/** The views shared by clients and guests; `audience` is checked on every call. */
function externalViews(audience: "client" | "guest") {
  return {
    deliverable(ctx: PolicyContext, data: ViewData, id: string): ClientDeliverableView | null {
      const row = visible(ctx, audience, "deliverable", id, data.deliverables.get(id));
      if (!row) return null;
      const shown = [...data.versions.values()].filter(
        (v) => v.deliverableId === id && v.isClientVisible && v.processingStatus !== "trashed",
      );
      const current = shown
        .filter((v) => v.processingStatus === "ready")
        .sort((a, b) => b.versionNumber - a.versionNumber)[0];
      const status = current ? clientStatus(ctx, data, current, row.deliveredAt !== null) : null;
      return {
        id: row.id,
        projectId: row.projectId,
        name: row.name,
        folderName: row.folderName,
        status,
        deliveredAt: iso(row.deliveredAt),
        versionCount: shown.length,
        currentVersion: current
          ? { id: current.id, versionNumber: current.versionNumber, reviewStatus: status! }
          : null,
        _perm: perm(ctx, "deliverable", id, row.rowVersion),
      };
    },

    /** `posterUrls` holds signed URLs by version id; the caller signs them. */
    version(
      ctx: PolicyContext,
      data: ViewData,
      id: string,
      posterUrls?: ReadonlyMap<string, string>,
    ): ClientVersionView | null {
      const row = visible(ctx, audience, "version", id, data.versions.get(id));
      if (!row) return null;
      return {
        id: row.id,
        deliverableId: row.deliverableId,
        versionNumber: row.versionNumber,
        processingStatus: row.processingStatus,
        reviewStatus: clientStatus(ctx, data, row, ctx.deliverables.get(row.deliverableId)!.delivered),
        durationFrames: row.durationFrames,
        fpsNum: row.fpsNum,
        fpsDen: row.fpsDen,
        width: row.width,
        height: row.height,
        createdAt: row.createdAt.toISOString(),
        posterUrl: posterUrls?.get(id) ?? null,
        openRequest: openRequestOf(ctx, data, id),
        _perm: perm(ctx, "version", id, row.rowVersion),
      };
    },

    comment(ctx: PolicyContext, data: ViewData, id: string): ClientCommentView | null {
      // Audience is checked here too, apart from the version's own visibility.
      const row = visible(ctx, audience, "comment", id, data.comments.get(id));
      if (!row || row.audience !== "client" || row.versionId === null) return null;
      const { mentions, ...said } = outsideContent(commentContent(data, row));
      return {
        ...(mentions ? { mentions } : {}),
        ...said,
        versionId: row.versionId,
        replyCount: repliesShown(ctx, data, id),
        _perm: perm(ctx, "comment", id),
      };
    },

    scriptVersion(ctx: PolicyContext, data: ViewData, id: string): ClientScriptVersionView | null {
      const row = visible(ctx, audience, "script_version", id, data.scriptVersions.get(id));
      if (!row) return null;
      return {
        id: row.id,
        title: row.title,
        projectId: row.projectId,
        versionNumber: row.versionNumber,
        reviewStatus: clientStatus(ctx, data, row, false),
        publishedAt: row.createdAt.toISOString(),
        openRequest: openRequestOf(ctx, data, id),
        _perm: perm(ctx, "script_version", id, row.rowVersion),
      };
    },

    /** `shownBlocks`: the ids in the document this reader gets; any other is not named to them. */
    scriptComment(ctx: PolicyContext, data: ViewData, id: string, shownBlocks: ReadonlySet<string>): ClientScriptCommentView | null {
      const row = visible(ctx, audience, "comment", id, data.comments.get(id));
      if (!row || row.audience !== "client" || row.scriptVersionId === null) return null;
      const said = outsideContent(commentContent(data, row));
      return {
        ...(said.mentions ? { mentions: said.mentions } : {}),
        id: said.id,
        parentId: said.parentId,
        blockId: row.scriptBlockId !== null && shownBlocks.has(row.scriptBlockId) ? row.scriptBlockId : null,
        body: said.body,
        plainText: said.plainText,
        author: said.author,
        createdAt: said.createdAt,
        updatedAt: said.updatedAt,
        resolvedAt: said.resolvedAt,
        deleted: said.deleted,
        replyCount: repliesShown(ctx, data, id),
        _perm: perm(ctx, "comment", id),
      };
    },

    storyboardVersion(ctx: PolicyContext, data: ViewData, id: string): ClientStoryboardVersionView | null {
      const row = visible(ctx, audience, "storyboard_version", id, data.storyboardVersions.get(id));
      if (!row) return null;
      return {
        id: row.id,
        title: row.title,
        aspectRatio: row.aspectRatio,
        projectId: row.projectId,
        versionNumber: row.versionNumber,
        reviewStatus: clientStatus(ctx, data, row, false),
        downloadEnabled: row.clientDownloadEnabled,
        publishedAt: row.createdAt.toISOString(),
        openRequest: openRequestOf(ctx, data, id),
        _perm: perm(ctx, "storyboard_version", id, row.rowVersion),
      };
    },

    /** The frames of a version, in order; none for one the reader may not see. `images` holds signed URLs by image id. */
    storyboardFrames(ctx: PolicyContext, data: ViewData, versionId: string, images: ReadonlyMap<string, FrameImageView>): ClientStoryboardFrameView[] {
      if (!visible(ctx, audience, "storyboard_version", versionId, data.storyboardVersions.get(versionId))) return [];
      return data.storyboardFrames
        .filter((frame) => frame.versionId === versionId)
        .map((frame) => ({
          id: frame.id,
          shotNumber: frame.shotNumber,
          caption: frame.caption,
          durationMs: frame.durationMs,
          image: (frame.imageId !== null && images.get(frame.imageId)) || null,
        }));
    },

    /** `shownFrames`: the frames of the version; any other is not named. */
    storyboardComment(ctx: PolicyContext, data: ViewData, id: string, shownFrames: ReadonlySet<string>): ClientStoryboardCommentView | null {
      const row = visible(ctx, audience, "comment", id, data.comments.get(id));
      if (!row || row.audience !== "client" || row.storyboardVersionId === null) return null;
      const said = commentContent(data, row);
      return {
        id: said.id,
        parentId: said.parentId,
        frameId: row.storyboardFrameId !== null && shownFrames.has(row.storyboardFrameId) ? row.storyboardFrameId : null,
        body: said.body,
        plainText: said.plainText,
        author: said.author,
        createdAt: said.createdAt,
        updatedAt: said.updatedAt,
        resolvedAt: said.resolvedAt,
        deleted: said.deleted,
        replyCount: repliesShown(ctx, data, id),
        _perm: perm(ctx, "comment", id),
      };
    },

    reviewRequest(ctx: PolicyContext, data: ViewData, id: string): ClientReviewRequestView | null {
      const row = visible(ctx, audience, "review_request", id, data.requests.get(id));
      // A video's request; a script's gets a view of its own (W5, W6).
      if (!row?.versionId || row.stage !== "client" || !ofViewersCompany(ctx, row)) return null;
      return { ...requestBody(data, row, row.versionId), _perm: perm(ctx, "review_request", id, row.rowVersion) };
    },
  };
}

export const toClientView = {
  ...externalViews("client"),
  project(ctx: PolicyContext, data: ViewData, id: string): ClientProjectView | null {
    const row = visible(ctx, "client", "project", id, data.projects.get(id));
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      dueAt: iso(row.dueAt),
      _perm: perm(ctx, "project", id),
    };
  },
};

export const toGuestView = {
  ...externalViews("guest"),
  project(ctx: PolicyContext, data: ViewData, id: string): GuestProjectView | null {
    const row = visible(ctx, "guest", "project", id, data.projects.get(id));
    return row ? { id: row.id, name: row.name, _perm: perm(ctx, "project", id) } : null;
  },
};
