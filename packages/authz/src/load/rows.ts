/** Comments and share links as the loaders join them to whatever they are about. */
import { comments, shareLinks } from "@repo/db";
import type { CommentFacts, ShareLinkFacts } from "../policy-context.js";

export const linkColumns = {
  linkId: shareLinks.id,
  linkScopeType: shareLinks.scopeType,
  linkDeliverableId: shareLinks.deliverableId,
  linkProjectId: shareLinks.projectId,
  linkFolderName: shareLinks.folderName,
  linkScriptId: shareLinks.scriptId,
  linkStoryboardId: shareLinks.storyboardId,
  linkCanvasId: shareLinks.canvasId,
  linkMode: shareLinks.mode,
  linkCanComment: shareLinks.canComment,
  linkCanApprove: shareLinks.canApprove,
  linkCanDownload: shareLinks.canDownload,
  linkStatus: shareLinks.status,
  linkExpiresAt: shareLinks.expiresAt,
};

export const commentColumns = {
  commentId: comments.id,
  commentTaskId: comments.taskId,
  commentScriptId: comments.scriptId,
  commentScriptVersionId: comments.scriptVersionId,
  commentStoryboardId: comments.storyboardId,
  commentStoryboardVersionId: comments.storyboardVersionId,
  commentCanvasId: comments.canvasId,
  commentCanvasPublicationId: comments.canvasPublicationId,
  audience: comments.audience,
  commentClientId: comments.clientId,
  authorUserId: comments.authorUserId,
  guestIdentityId: comments.guestIdentityId,
  commentDeletedAt: comments.deletedAt,
};

type CommentRow = {
  [K in keyof typeof commentColumns]: (typeof commentColumns)[K]["_"]["data"] | null;
};

export function addComment(into: Map<string, CommentFacts>, row: CommentRow, versionId: string | null, canvasProjectId: string | null = null): void {
  if (row.commentId === null) return;
  into.set(row.commentId, {
    id: row.commentId,
    versionId,
    taskId: row.commentTaskId,
    scriptId: row.commentScriptId,
    scriptVersionId: row.commentScriptVersionId,
    storyboardId: row.commentStoryboardId,
    storyboardVersionId: row.commentStoryboardVersionId,
    canvasProjectId,
    canvasPublicationId: row.commentCanvasPublicationId,
    audience: row.audience!,
    clientId: row.commentClientId,
    authorUserId: row.authorUserId,
    guestIdentityId: row.guestIdentityId,
    deleted: row.commentDeletedAt !== null,
  });
}

type LinkRow = {
  [K in keyof typeof linkColumns]: (typeof linkColumns)[K]["_"]["data"] | null;
};

export function addLink(into: Map<string, ShareLinkFacts>, row: LinkRow, now: number, canvas?: Pick<ShareLinkFacts, "canvasProjectId" | "canvasItems">): void {
  if (row.linkId === null) return;
  const expired = row.linkExpiresAt !== null && row.linkExpiresAt.getTime() <= now;
  into.set(row.linkId, {
    id: row.linkId,
    scopeType: row.linkScopeType!,
    deliverableId: row.linkDeliverableId,
    projectId: row.linkProjectId,
    folderName: row.linkFolderName,
    scriptId: row.linkScriptId,
    storyboardId: row.linkStoryboardId,
    ...canvas,
    mode: row.linkMode!,
    canComment: row.linkCanComment!,
    canApprove: row.linkCanApprove!,
    canDownload: row.linkCanDownload!,
    status: row.linkStatus === "revoked" ? "revoked" : expired ? "expired" : "active",
  });
}
