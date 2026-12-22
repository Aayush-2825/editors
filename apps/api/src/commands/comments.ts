/**
 * F4 comment/annotate. The audience is decided here and nowhere else (D9):
 * staff top level is internal unless a PM or owner picks otherwise, clients and
 * guests write to the client audience, and replies inherit their parent's.
 * Replies are one level deep.
 */
import {
  and,
  auditLogs,
  comments,
  eq,
  generateId,
  isNotNull,
  isNull,
  type ScopedRepository,
} from "@repo/db";
import type { CommentAudience } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { guestIdentityFor } from "./guests.js";
import type { AuditSource } from "./support.js";

export type CommentAuthor =
  | { kind: "staff"; userId: string; mayChooseAudience: boolean }
  | { kind: "client"; userId: string }
  | { kind: "guest"; shareLinkId: string; email: string; name: string };

export interface CreateCommentInput {
  readonly version: {
    id: string;
    workspaceId: string;
    /** Known once the file is probed; a frame past it is refused (F4). */
    durationFrames?: number | null;
  };
  readonly author: CommentAuthor;
  readonly body: string;
  /** Stored as sent: the source frame the client saw, or `null` for a general note. */
  readonly frame: number | null;
  readonly parentId?: string | null;
  /** Honoured only for a top-level comment by a PM or owner. */
  readonly requestedAudience?: CommentAudience;
}

/** Gate 1 creates no drawings (§6.4); a request carrying one is refused whole. */
export function refuseAnnotation(body: { annotation?: unknown }): void {
  if (body.annotation !== undefined) {
    throw new ApiHttpError(422, "ANNOTATION_NOT_ACCEPTED", "Drawings cannot be added to comments.");
  }
}

/** The body as a one-paragraph TipTap document, as migration 0011 wrote old ones. */
const toRichText = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

export async function createComment(repo: ScopedRepository, input: CreateCommentInput) {
  const { version, author, frame } = input;
  const authorUserId = author.kind === "guest" ? null : author.userId;
  const lastFrame = version.durationFrames;
  if (frame !== null && lastFrame !== undefined && lastFrame !== null && frame > lastFrame) {
    throw new ApiHttpError(422, "FRAME_OUT_OF_RANGE", `Frame ${frame} is past the end of the video.`);
  }

  return repo.transaction(async (tx) => {
    let inherited: CommentAudience | undefined;
    if (input.parentId) {
      const [parent] = await tx
        .select({ audience: comments.audience, parentId: comments.parentId })
        .from(comments)
        .where(
          and(
            eq(comments.id, input.parentId),
            eq(comments.versionId, version.id),
            isNull(comments.deletedAt),
          ),
        )
        .limit(1);
      // Clients and guests cannot see internal comments, so cannot reply to one.
      if (!parent || (author.kind !== "staff" && parent.audience !== "client")) {
        throw new ApiHttpError(404, "COMMENT_NOT_FOUND", "Parent comment not found.");
      }
      if (parent.parentId) {
        throw new ApiHttpError(422, "REPLY_DEPTH", "Reply to the first comment of the thread.");
      }
      inherited = parent.audience;
    }

    const audience: CommentAudience =
      inherited ??
      (author.kind !== "staff"
        ? "client"
        : author.mayChooseAudience
          ? (input.requestedAudience ?? "internal")
          : "internal");

    const guest =
      author.kind === "guest" ? await guestIdentityFor(tx, version.workspaceId, author) : null;

    const [comment] = await tx
      .insert(comments)
      .values({
        id: generateId(),
        workspaceId: version.workspaceId,
        versionId: version.id,
        parentId: input.parentId ?? null,
        authorUserId,
        guestIdentityId: guest?.id ?? null,
        guestName: author.kind === "guest" ? author.name : null,
        frame,
        body: toRichText(input.body),
        plainText: input.body,
        audience,
      })
      .returning();

    return { comment: comment! };
  });
}

/**
 * Resolve or reopen. Comments have no row version, so this is one conditional
 * update: no row means the state is already reached, and nothing is audited.
 */
export async function setCommentResolved(
  repo: ScopedRepository,
  input: { commentId: string; resolved: boolean; audit: AuditSource },
): Promise<void> {
  const { commentId, resolved, audit } = input;
  await repo.transaction(async (tx) => {
    const now = new Date();
    const [changed] = await tx
      .update(comments)
      .set({ resolvedAt: resolved ? now : null, updatedAt: now })
      .where(
        and(
          eq(comments.id, commentId),
          resolved ? isNull(comments.resolvedAt) : isNotNull(comments.resolvedAt),
          isNull(comments.deletedAt),
        ),
      )
      .returning({ versionId: comments.versionId });
    if (!changed) return;
    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: tx.workspaceId,
      actorUserId: audit.actorUserId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
      action: resolved ? "comment.resolved" : "comment.reopened",
      targetType: "comment",
      targetId: commentId,
      metadata: { versionId: changed.versionId },
    });
  });
}
