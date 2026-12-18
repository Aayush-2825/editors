import type { comments, deliverables, versions } from "@repo/db";
import type { ShareLinkScopeType } from "@repo/shared";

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
    fps: row.fpsNum && row.fpsDen ? Math.round(row.fpsNum / row.fpsDen) : null,
    width: row.width,
    height: row.height,
    transcodeStatus: row.processingStatus,
    transcodeError: row.transcodeError,
    isClientVisible: row.isClientVisible,
    clientDownloadEnabled: row.clientDownloadEnabled,
    createdById: row.uploadedBy,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The player's fallback rate, used until a version has been probed. */
const FALLBACK_FPS = 24;

interface FrameRate {
  fpsNum: number | null;
  fpsDen: number | null;
}

const framesPerSecond = ({ fpsNum, fpsDen }: FrameRate): number =>
  fpsNum && fpsDen ? fpsNum / fpsDen : FALLBACK_FPS;

/** Comments are stored by frame (§7.4); the wire still speaks milliseconds. */
export const frameFromMs = (timestampMs: number, rate: FrameRate): number =>
  Math.round((timestampMs / 1000) * framesPerSecond(rate));

/** A comment row under the field names the API has always used. */
export function toCommentWire(
  row: typeof comments.$inferSelect,
  rate: FrameRate,
  guestName: string | null = null,
) {
  const frame = row.frame ?? 0;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    versionId: row.versionId,
    parentId: row.parentId,
    authorUserId: row.authorUserId,
    guestName,
    timestampMs: Math.round((frame * 1000) / framesPerSecond(rate)),
    frameNumber: frame,
    body: row.plainText,
    visibility: row.audience,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The `scope` the API has always returned. A project-wide link was stored as
 * `folder` with no folder name.
 */
export function shareScopeWire(scopeType: ShareLinkScopeType): "video" | "folder" {
  return scopeType === "deliverable" ? "video" : "folder";
}
