import type { comments, deliverables, projects, versions } from "@repo/db";
import { timestampMsForFrame, type ShareLinkScope, type StoredLinkScope } from "@repo/shared";

/**
 * JSON wire names that predate the A4.2 renames (ARCHITECTURE §7.1). Responses
 * keep them; only the storage changed.
 */

/** `durationMs` from the frame count and rational frame rate; null until probed. */
export function durationMsOf(version: {
  durationFrames: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
}): number | null {
  const { durationFrames, fpsNum, fpsDen } = version;
  if (durationFrames === null || !fpsNum || !fpsDen) return null;
  return Math.round((durationFrames * fpsDen * 1000) / fpsNum);
}

/**
 * A deliverable row as the `asset` the API has always returned. Visibility now
 * lives on versions, so the caller passes whether any version is client-visible.
 * Columns the old shape never had (the payee among them) are left out. This is
 * a staff shape: clients and guests get the projections in `external-media.ts`.
 */
export function toAssetWire(
  row: typeof deliverables.$inferSelect,
  options: { isClientVisible: boolean },
) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    taskId: row.taskId,
    title: row.name,
    assetKind: "edit" as const,
    folderName: row.folderName,
    isClientVisible: options.isClientVisible,
    createdById: row.createdById,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A project row as create, update and script conversion answer it: never its place in the tree. */
export function toProjectWire(row: typeof projects.$inferSelect) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    clientId: row.clientId,
    name: row.name,
    description: row.description,
    status: row.status,
    dueAt: row.dueAt,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A version row under the field names the API has always used. */
export function toVersionWire(row: typeof versions.$inferSelect) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    assetId: row.deliverableId,
    versionNumber: row.versionNumber,
    originalObjectKey: row.originalKey,
    hlsMasterKey: row.hlsMasterKey,
    posterKey: row.posterKey,
    vttSpriteKey: row.vttSpriteKey,
    fileSizeBytes: row.sizeBytes,
    durationMs: durationMsOf(row),
    // Rounded, for lists only: the player counts frames with the exact rate.
    fps: row.fpsNum && row.fpsDen ? Math.round(row.fpsNum / row.fpsDen) : null,
    fpsNum: row.fpsNum,
    fpsDen: row.fpsDen,
    durationFrames: row.durationFrames,
    width: row.width,
    height: row.height,
    transcodeStatus: row.processingStatus,
    transcodeError: row.transcodeError,
    reviewStatus: row.reviewStatus,
    isClientVisible: row.isClientVisible,
    clientDownloadEnabled: row.clientDownloadEnabled,
    createdById: row.uploadedBy,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

interface FrameRate {
  fpsNum: number | null;
  fpsDen: number | null;
}

/**
 * A comment row under the field names the API has always used. The frame is the
 * stored truth; the milliseconds are derived from it and are null for a general
 * note or an unprobed version.
 */
export function toCommentWire(
  row: typeof comments.$inferSelect,
  { fpsNum, fpsDen }: FrameRate,
) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    versionId: row.versionId,
    parentId: row.parentId,
    authorUserId: row.authorUserId,
    guestName: row.guestName,
    timestampMs:
      row.frame !== null && fpsNum && fpsDen ? timestampMsForFrame(row.frame, { num: fpsNum, den: fpsDen }) : null,
    frameNumber: row.frame,
    body: row.plainText,
    visibility: row.audience,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...aboutOf(row),
  };
}

/** Which note the team's thread is about. Such a row is internal, so only staff ever get it. */
const aboutOf = (row: typeof comments.$inferSelect) => (row.aboutCommentId !== null ? { aboutCommentId: row.aboutCommentId } : {});

/** A note on a script version, as staff read it. */
export const toVersionCommentWire = (row: typeof comments.$inferSelect, authorName: string | null) => ({
  id: row.id,
  scriptVersionId: row.scriptVersionId,
  parentId: row.parentId,
  blockId: row.scriptBlockId,
  authorUserId: row.authorUserId,
  authorName,
  authorDisplayName: authorName ?? row.guestName ?? "Reviewer",
  body: row.plainText,
  visibility: row.audience,
  resolvedAt: row.resolvedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  ...aboutOf(row),
});

/**
 * The `scope` the API has always returned. A project-wide link was stored as
 * `folder` with no folder name.
 */
export function shareScopeWire(scopeType: StoredLinkScope): ShareLinkScope {
  if (scopeType === "script" || scopeType === "storyboard" || scopeType === "canvas") return scopeType;
  return scopeType === "deliverable" ? "video" : "folder";
}

/** A task as its routes return it: without what the server keeps for itself. */
export function toTaskWire<T extends object>(row: T): Omit<T, "uploadSessionId"> {
  const wire: T & { uploadSessionId?: unknown } = { ...row };
  delete wire.uploadSessionId;
  return wire;
}

/** A workspace as routes return it whole: its time zone has routes of its own. */
export function toWorkspaceWire<T extends object>(row: T): Omit<T, "timeZone"> {
  const wire: T & { timeZone?: unknown } = { ...row };
  delete wire.timeZone;
  return wire;
}
