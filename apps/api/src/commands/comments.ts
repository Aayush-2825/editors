/**
 * F4 comment/annotate. The audience is decided here and nowhere else (D9):
 * staff top level is internal unless a PM or owner picks otherwise, clients and
 * guests write to the client audience, and replies inherit their parent's.
 */
import {
  and,
  comments,
  eq,
  generateId,
  isNull,
  videoAnnotations,
  type ScopedRepository,
} from "@repo/db";
import type { CommentAudience, NormalizedAnnotationElement } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { guestIdentityFor } from "./guests.js";
import { frameFromMs } from "../lib/media-wire.js";

export type CommentAuthor =
  | { kind: "staff"; userId: string; mayChooseAudience: boolean }
  | { kind: "client"; userId: string }
  | { kind: "guest"; shareLinkId: string; email: string; name: string };

export interface CreateCommentInput {
  readonly version: {
    id: string;
    workspaceId: string;
    fpsNum: number | null;
    fpsDen: number | null;
    /** Known once the file is probed; a frame past it is refused (F4). */
    durationFrames?: number | null;
  };
  readonly author: CommentAuthor;
  readonly body: string;
  readonly timestampMs: number;
  readonly frameNumber: number;
  readonly parentId?: string | null;
  /** Honoured only for a top-level comment by a PM or owner. */
  readonly requestedAudience?: CommentAudience;
  readonly annotation?: { aspectRatio: string; elements: NormalizedAnnotationElement[] };
}

/** The body as a one-paragraph TipTap document, as migration 0011 wrote old ones. */
const toRichText = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

export async function createComment(repo: ScopedRepository, input: CreateCommentInput) {
  const { version, author } = input;
  const authorUserId = author.kind === "guest" ? null : author.userId;
  const lastFrame = version.durationFrames;
  if (lastFrame !== undefined && lastFrame !== null && input.frameNumber > lastFrame) {
    throw new ApiHttpError(422, "FRAME_OUT_OF_RANGE", `Frame ${input.frameNumber} is past the end of the video.`);
  }

  return repo.transaction(async (tx) => {
    let inherited: CommentAudience | undefined;
    if (input.parentId) {
      const [parent] = await tx
        .select({ audience: comments.audience })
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
        frame: frameFromMs(input.timestampMs, version),
        body: toRichText(input.body),
        plainText: input.body,
        audience,
      })
      .returning();

    let annotation = null;
    if (input.annotation) {
      const [row] = await tx
        .insert(videoAnnotations)
        .values({
          id: generateId(),
          workspaceId: version.workspaceId,
          versionId: version.id,
          commentId: comment!.id,
          authorUserId,
          timestampMs: input.timestampMs,
          frameNumber: input.frameNumber,
          aspectRatio: input.annotation.aspectRatio,
          elements: input.annotation.elements,
        })
        .returning();
      annotation = row ?? null;
    }

    return { comment: comment!, annotation, guestName: guest?.name ?? null };
  });
}
