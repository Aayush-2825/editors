/**
 * Client and guest projections (§5.9, Invariant 12). Each field is picked by
 * name: never spread a database row into a view here.
 */
import type { PolicyContext } from "../../policy-context.js";
import type { ViewData } from "../view-data.js";
import { commentContent, iso, perm, person, reviewers, visible, type RequestRow } from "./common.js";
import type {
  ClientCommentView,
  ClientDeliverableView,
  ClientProjectView,
  ClientReviewRequestView,
  ClientVersionView,
  GuestProjectView,
} from "./types.js";

function requestBody(data: ViewData, request: RequestRow): Omit<ClientReviewRequestView, "_perm"> {
  return {
    id: request.id,
    versionId: request.versionId,
    stage: "client",
    status: request.status,
    message: request.message,
    dueAt: iso(request.dueAt),
    requestedBy: person(data, request.requestedBy),
    reviewers: reviewers(data, request, false),
  };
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
      return {
        id: row.id,
        projectId: row.projectId,
        name: row.name,
        status: current?.reviewStatus ?? null,
        deliveredAt: iso(row.deliveredAt),
        versionCount: shown.length,
        currentVersion: current
          ? { id: current.id, versionNumber: current.versionNumber, reviewStatus: current.reviewStatus }
          : null,
        _perm: perm(ctx, "deliverable", id, row.rowVersion),
      };
    },

    version(ctx: PolicyContext, data: ViewData, id: string): ClientVersionView | null {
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
        reviewStatus: row.reviewStatus,
        durationFrames: row.durationFrames,
        fpsNum: row.fpsNum,
        fpsDen: row.fpsDen,
        width: row.width,
        height: row.height,
        createdAt: row.createdAt.toISOString(),
        openRequest: open ? requestBody(data, open) : null,
        _perm: perm(ctx, "version", id, row.rowVersion),
      };
    },

    comment(ctx: PolicyContext, data: ViewData, id: string): ClientCommentView | null {
      // Audience is checked here too, apart from the version's own visibility.
      const row = visible(ctx, audience, "comment", id, data.comments.get(id));
      if (!row || row.audience !== "client") return null;
      return {
        ...commentContent(data, row),
        replyCount: [...data.comments.values()].filter((c) => c.parentId === id && c.audience === "client")
          .length,
        _perm: perm(ctx, "comment", id, 0),
      };
    },

    reviewRequest(ctx: PolicyContext, data: ViewData, id: string): ClientReviewRequestView | null {
      const row = visible(ctx, audience, "review_request", id, data.requests.get(id));
      if (!row || row.stage !== "client") return null;
      return { ...requestBody(data, row), _perm: perm(ctx, "review_request", id, row.rowVersion) };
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
      _perm: perm(ctx, "project", id, 0),
    };
  },
};

export const toGuestView = {
  ...externalViews("guest"),
  project(ctx: PolicyContext, data: ViewData, id: string): GuestProjectView | null {
    const row = visible(ctx, "guest", "project", id, data.projects.get(id));
    return row ? { id: row.id, name: row.name, _perm: perm(ctx, "project", id, 0) } : null;
  },
};
