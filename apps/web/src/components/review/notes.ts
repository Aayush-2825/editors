/** One shape for a comment on the review screen, whichever projection it came from. */
import type { ClientCommentRow, Perm, VideoCommentRow } from "@/lib/api-client";
import type { Mention } from "@/lib/mentions";
import { disabledCopy } from "@/lib/reason-copy";

export interface ReviewNote {
  id: string;
  parentId: string | null;
  /** Null for a general note or a reply. */
  frame: number | null;
  body: string;
  author: string;
  audience: "internal" | "client";
  resolved: boolean;
  perm: Perm | undefined;
  mentions?: Mention[];
}

export const staffNotes = (comments: VideoCommentRow[]): ReviewNote[] =>
  comments.map((c) => ({
    id: c.id,
    parentId: c.parentId,
    frame: c.frameNumber,
    body: c.body,
    author: c.authorDisplayName,
    audience: c.visibility === "client" ? "client" : "internal",
    resolved: c.resolvedAt !== null,
    perm: c._perm,
    mentions: c.mentions,
  }));

export const externalNotes = (comments: ClientCommentRow[]): ReviewNote[] =>
  comments.map((c) => ({
    id: c.id,
    parentId: c.parentId,
    frame: c.frame,
    body: c.plainText ?? "",
    author: c.author.name ?? "Reviewer",
    // Whatever reaches a client or guest has been shared with them.
    audience: "client",
    resolved: c.resolvedAt !== null,
    perm: c._perm,
    mentions: c.mentions,
  }));

/** Whether to offer the composer, and why it is disabled if it is. */
export function commentAccess(perm: Perm | undefined, copy = disabledCopy) {
  const reason = perm?.denied?.comment;
  return {
    canComment: perm?.actions.includes("comment") ?? false,
    commentDisabledReason:
      reason === "state" || reason === "read_only" ? copy("comment", reason) : undefined,
  };
}
