/**
 * Client and guest projections in the shape the player reads. Frames pass
 * through untouched; only the display milliseconds are derived.
 */
import { timestampMsForFrame } from "@repo/shared";
import type { ClientCommentRow, ClientVersionRow, VideoCommentRow } from "@/lib/api-client";

export function toPlayerVersion(version: ClientVersionRow) {
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    fpsNum: version.fpsNum,
    fpsDen: version.fpsDen,
    durationFrames: version.durationFrames,
    width: version.width,
    height: version.height,
    transcodeStatus: version.processingStatus === "trashed" ? "failed" : version.processingStatus,
    // Whatever reaches a client or guest has been shared with them.
    isClientVisible: true,
  } as const;
}

export function toPlayerComments(
  comments: ClientCommentRow[],
  { fpsNum, fpsDen }: ClientVersionRow,
): VideoCommentRow[] {
  return comments.map((comment) => ({
    id: comment.id,
    versionId: comment.versionId,
    parentId: comment.parentId,
    authorDisplayName: comment.author.name ?? "Reviewer",
    timestampMs:
      comment.frame !== null && fpsNum && fpsDen
        ? timestampMsForFrame(comment.frame, { num: fpsNum, den: fpsDen })
        : null,
    frameNumber: comment.frame,
    body: comment.plainText ?? "",
    visibility: "client",
    resolvedAt: comment.resolvedAt,
    createdAt: comment.createdAt,
  }));
}
