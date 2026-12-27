import type { PolicyContext } from "../../policy-context.js";
import type { ViewData } from "../view-data.js";
import { commentContent, iso, perm, person, reviewers, visible, type RequestRow } from "./common.js";
import type {
  StaffCommentView,
  StaffDeliverableView,
  StaffProjectView,
  StaffReviewRequestView,
  StaffVersionView,
} from "./types.js";

function requestBody(data: ViewData, request: RequestRow, versionId: string): Omit<StaffReviewRequestView, "_perm"> {
  return {
    id: request.id,
    versionId,
    stage: request.stage,
    status: request.status,
    rule: request.rule,
    isFinal: request.isFinal,
    message: request.message,
    dueAt: iso(request.dueAt),
    requestedBy: person(data, request.requestedBy),
    reviewers: reviewers(data, request, true),
  };
}

export const toStaffView = {
  project(ctx: PolicyContext, data: ViewData, id: string): StaffProjectView | null {
    const row = visible(ctx, "member", "project", id, data.projects.get(id));
    if (!row) return null;
    return {
      id: row.id,
      clientId: row.clientId,
      name: row.name,
      description: row.description,
      status: row.status,
      dueAt: iso(row.dueAt),
      _perm: perm(ctx, "project", id),
    };
  },

  deliverable(ctx: PolicyContext, data: ViewData, id: string): StaffDeliverableView | null {
    const row = visible(ctx, "member", "deliverable", id, data.deliverables.get(id));
    if (!row) return null;
    const own = [...data.versions.values()].filter(
      (v) => v.deliverableId === id && v.processingStatus !== "trashed",
    );
    const current = own.find((v) => v.id === row.currentVersionId);
    return {
      id: row.id,
      projectId: row.projectId,
      taskId: row.taskId,
      name: row.name,
      folderName: row.folderName,
      status: row.status,
      isArchived: row.isArchived,
      deliveredAt: iso(row.deliveredAt),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      versionCount: own.length,
      currentVersion: current
        ? { id: current.id, versionNumber: current.versionNumber, reviewStatus: current.reviewStatus }
        : null,
      _perm: perm(ctx, "deliverable", id, row.rowVersion),
    };
  },

  version(ctx: PolicyContext, data: ViewData, id: string): StaffVersionView | null {
    const row = visible(ctx, "member", "version", id, data.versions.get(id));
    if (!row) return null;
    const open = [...data.requests.values()].find((r) => r.versionId === id && r.status === "open");
    return {
      id: row.id,
      deliverableId: row.deliverableId,
      versionNumber: row.versionNumber,
      processingStatus: row.processingStatus,
      reviewStatus: row.reviewStatus,
      isClientVisible: row.isClientVisible,
      clientDownloadEnabled: row.clientDownloadEnabled,
      sizeBytes: row.sizeBytes,
      transcodeError: row.transcodeError,
      durationFrames: row.durationFrames,
      fpsNum: row.fpsNum,
      fpsDen: row.fpsDen,
      width: row.width,
      height: row.height,
      createdAt: row.createdAt.toISOString(),
      uploadedBy: person(data, row.uploadedBy),
      openRequest: open ? requestBody(data, open, id) : null,
      _perm: perm(ctx, "version", id, row.rowVersion),
    };
  },

  comment(ctx: PolicyContext, data: ViewData, id: string): StaffCommentView | null {
    const row = visible(ctx, "member", "comment", id, data.comments.get(id));
    if (!row) return null;
    return {
      ...commentContent(data, row),
      ...(row.aboutCommentId !== null ? { aboutCommentId: row.aboutCommentId } : {}),
      audience: row.audience,
      replyCount: [...data.comments.values()].filter((c) => c.parentId === id).length,
      _perm: perm(ctx, "comment", id),
    };
  },

  reviewRequest(ctx: PolicyContext, data: ViewData, id: string): StaffReviewRequestView | null {
    const row = visible(ctx, "member", "review_request", id, data.requests.get(id));
    // A video's request; a script's names no version here and gets a view of its own (W5).
    if (!row?.versionId) return null;
    return { ...requestBody(data, row, row.versionId), _perm: perm(ctx, "review_request", id, row.rowVersion) };
  },
};
