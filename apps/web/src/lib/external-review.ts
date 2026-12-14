/**
 * The player speaks milliseconds; client and guest projections speak frames
 * (§7.4). These turn one into the other.
 */
import type {
  ClientCommentRow,
  ClientVersionRow,
  VideoAnnotationRow,
  VideoCommentRow,
} from "@/lib/api-client";

/** The rate the player and the server assume until a version has been probed. */
const FALLBACK_FPS = 24;

const framesPerSecond = ({ fpsNum, fpsDen }: ClientVersionRow) =>
  fpsNum && fpsDen ? fpsNum / fpsDen : FALLBACK_FPS;

const msAt = (frame: number, version: ClientVersionRow) =>
  Math.round((frame * 1000) / framesPerSecond(version));

export function toPlayerVersion(version: ClientVersionRow) {
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    fps: Math.round(framesPerSecond(version)),
    width: version.width,
    height: version.height,
    durationMs: version.durationFrames === null ? null : msAt(version.durationFrames, version),
    transcodeStatus: version.processingStatus === "trashed" ? "failed" : version.processingStatus,
    // Whatever reaches a client or guest has been shared with them.
    isClientVisible: true,
  } as const;
}

export function toPlayerComments(
  comments: ClientCommentRow[],
  version: ClientVersionRow,
): VideoCommentRow[] {
  return comments.map((comment) => ({
    id: comment.id,
    versionId: comment.versionId,
    parentId: comment.parentId,
    authorDisplayName: comment.author.name ?? "Reviewer",
    timestampMs: msAt(comment.frame ?? 0, version),
    frameNumber: comment.frame ?? 0,
    body: comment.plainText ?? "",
    visibility: "client",
    resolvedAt: comment.resolvedAt,
    createdAt: comment.createdAt,
  }));
}

export function toPlayerAnnotations(
  comments: ClientCommentRow[],
  version: ClientVersionRow,
): VideoAnnotationRow[] {
  return comments.flatMap((comment) =>
    comment.annotations.map((annotation) => ({
      id: annotation.id,
      versionId: comment.versionId,
      commentId: comment.id,
      timestampMs: msAt(annotation.frame, version),
      frameNumber: annotation.frame,
      aspectRatio: annotation.aspectRatio,
      elements: annotation.elements,
    })),
  );
}
