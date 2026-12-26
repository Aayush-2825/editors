/**
 * Client and guest projections (§5.9, Invariant 12). Each field is picked by
 * name: never spread a database row into a view here.
 */
import type { PolicyContext } from "../../policy-context.js";
import type { ViewData } from "../view-data.js";
import { commentContent, iso, perm, person, visible, type RequestRow } from "./common.js";
import type {
  ClientCommentView,
  ClientDeliverableView,
  ClientProjectView,
  ClientReviewRequestView,
  ClientReviewStatus,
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
 * Only the client stage is visible outside: what an internal review is doing,
 * including changes it asked for, reads as `in_preparation`.
 */
function clientStatus(
  data: ViewData,
  version: NonNullable<ReturnType<ViewData["versions"]["get"]>>,
  delivered: boolean,
): ClientReviewStatus {
  if (version.reviewStatus === "approved") return delivered ? "delivered" : "approved";
  const atClientStage = (status: "open" | "changes_requested") =>
    [...data.requests.values()].some(
      (r) => r.versionId === version.id && r.stage === "client" && r.status === status,
    );
  if (version.reviewStatus === "in_review" && atClientStage("open")) return "awaiting_review";
  if (version.reviewStatus === "changes_requested" && atClientStage("changes_requested")) {
    return "changes_requested";
  }
  return "in_preparation";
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
      const status = current ? clientStatus(data, current, row.deliveredAt !== null) : null;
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
      // Internal-stage requests are invisible to clients and guests (§5.6).
      const open = [...data.requests.values()].find(
        (r) => r.versionId === id && r.status === "open" && r.stage === "client",
      );
      return {
        id: row.id,
        deliverableId: row.deliverableId,
        versionNumber: row.versionNumber,
        processingStatus: row.processingStatus,
        reviewStatus: clientStatus(data, row, ctx.deliverables.get(row.deliverableId)!.delivered),
        durationFrames: row.durationFrames,
        fpsNum: row.fpsNum,
        fpsDen: row.fpsDen,
        width: row.width,
        height: row.height,
        createdAt: row.createdAt.toISOString(),
        posterUrl: posterUrls?.get(id) ?? null,
        openRequest: open ? requestBody(data, open, id) : null,
        _perm: perm(ctx, "version", id, row.rowVersion),
      };
    },

    comment(ctx: PolicyContext, data: ViewData, id: string): ClientCommentView | null {
      // Audience is checked here too, apart from the version's own visibility.
      const row = visible(ctx, audience, "comment", id, data.comments.get(id));
      if (!row || row.audience !== "client" || row.versionId === null) return null;
      return {
        ...commentContent(data, row),
        versionId: row.versionId,
        replyCount: [...data.comments.values()].filter(
          (c) => c.parentId === id && c.audience === "client" && c.deletedAt === null,
        ).length,
        _perm: perm(ctx, "comment", id),
      };
    },

    reviewRequest(ctx: PolicyContext, data: ViewData, id: string): ClientReviewRequestView | null {
      const row = visible(ctx, audience, "review_request", id, data.requests.get(id));
      // A video's request; a script's gets a view of its own (W5, W6).
      if (!row?.versionId || row.stage !== "client") return null;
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
