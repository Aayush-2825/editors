/**
 * F4 comment/annotate. The audience is decided here and nowhere else (D9):
 * staff top level is internal unless a PM or owner picks otherwise, clients and
 * guests write to the client audience, and replies inherit their parent's.
 * Replies are one level deep. A comment is about a subject: a version, or a task,
 * whose comments are the team's own and always internal (0024).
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

interface CommentText {
  readonly body: string;
  readonly parentId?: string | null;
}

export interface VersionComment extends CommentText {
  readonly subject: {
    readonly kind: "version";
    readonly id: string;
    /** Known once the file is probed; a frame past it is refused (F4). */
    readonly durationFrames?: number | null;
  };
  readonly author: CommentAuthor;
  /** Stored as sent: the source frame the client saw, or `null` for a general note. */
  readonly frame: number | null;
  /** Honoured only for a top-level comment by a PM or owner. */
  readonly requestedAudience?: CommentAudience;
}

export interface TaskComment extends CommentText {
  readonly subject: { readonly kind: "task"; readonly id: string };
  readonly author: Extract<CommentAuthor, { kind: "staff" }>;
}

export type CreateCommentInput = VersionComment | TaskComment;

/** What only a comment on a version has: a frame, and an audience to choose. */
function placeOf(input: CreateCommentInput): { frame: number | null; audience: CommentAudience } {
  if (input.subject.kind === "task") return { frame: null, audience: "internal" };
  const { subject, author, frame, requestedAudience } = input as VersionComment;
  const last = subject.durationFrames;
  if (frame !== null && last !== undefined && last !== null && frame > last) {
    throw new ApiHttpError(422, "FRAME_OUT_OF_RANGE", `Frame ${frame} is past the end of the video.`);
  }
  if (author.kind !== "staff") return { frame, audience: "client" };
  return { frame, audience: (author.mayChooseAudience ? requestedAudience : undefined) ?? "internal" };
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
  const { subject, author } = input;
  const authorUserId = author.kind === "guest" ? null : author.userId;
  const place = placeOf(input);

  return repo.transaction(async (tx) => {
    let inherited: CommentAudience | undefined;
    if (input.parentId) {
      const [parent] = await tx
        .select({ audience: comments.audience, parentId: comments.parentId })
        .from(comments)
        .where(
          and(
            eq(comments.id, input.parentId),
            eq(subject.kind === "version" ? comments.versionId : comments.taskId, subject.id),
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

    const guest = author.kind === "guest" ? await guestIdentityFor(tx, tx.workspaceId, author) : null;

    const [comment] = await tx
      .insert(comments)
      .values({
        id: generateId(),
        workspaceId: tx.workspaceId,
        versionId: subject.kind === "version" ? subject.id : null,
        taskId: subject.kind === "task" ? subject.id : null,
        parentId: input.parentId ?? null,
        authorUserId,
        guestIdentityId: guest?.id ?? null,
        guestName: author.kind === "guest" ? author.name : null,
        frame: place.frame,
        body: toRichText(input.body),
        plainText: input.body,
        audience: inherited ?? place.audience,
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
      .returning({ versionId: comments.versionId, taskId: comments.taskId });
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
      metadata: changed.versionId !== null ? { versionId: changed.versionId } : { taskId: changed.taskId },
    });
  });
}
