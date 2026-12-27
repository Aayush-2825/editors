import type { Perm, ResourceAction, ResourceKind } from "../../actions.js";
import type { ActorKind } from "../../actor.js";
import { allowedActions, toPerm } from "../../allowed-actions.js";
import { authorize } from "../../authorize.js";
import type { PolicyContext } from "../../policy-context.js";
import type { ViewData } from "../view-data.js";
import type { AnnotationView, AuthorView, PersonView, ReviewerView } from "./types.js";

export type RequestRow = NonNullable<ReturnType<ViewData["requests"]["get"]>>;
export type CommentRow = NonNullable<ReturnType<ViewData["comments"]["get"]>>;

export const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

/**
 * The row, only if this actor may see it. Every projection starts here, so no
 * caller can render a row it forgot to authorize. A projection used for the
 * wrong kind of actor is a programming error.
 */
export function visible<T>(
  ctx: PolicyContext,
  audience: ActorKind,
  kind: ResourceKind,
  id: string,
  row: T | undefined,
): T | null {
  if (ctx.actor.kind !== audience) {
    throw new Error(`A ${audience} view was asked for a ${ctx.actor.kind}.`);
  }
  return row !== undefined && authorize(ctx, { kind, id }, "view").allow ? row : null;
}

export function perm<K extends ResourceKind>(
  ctx: PolicyContext,
  kind: K,
  id: string,
  rowVersion?: number,
): Perm<ResourceAction<K>> {
  return toPerm(allowedActions(ctx, { kind, id }), rowVersion);
}

export function person(data: ViewData, userId: string): PersonView | null {
  const found = data.people.get(userId);
  return found ? { name: found.name, role: found.role } : null;
}

export function reviewers(data: ViewData, request: RequestRow, showGuestEmail: boolean): ReviewerView[] {
  return [...request.reviewers.values()].map((seat): ReviewerView => {
    if (seat.userId === null) {
      return { kind: "guest", name: showGuestEmail ? seat.guestEmail : null, role: null, state: seat.state };
    }
    const who = person(data, seat.userId);
    return { kind: "user", name: who?.name ?? null, role: who?.role ?? null, state: seat.state };
  });
}

/** The content of a comment; nothing of it survives deletion (Invariant 7). */
export function commentContent(data: ViewData, row: CommentRow) {
  const deleted = row.deletedAt !== null;
  const who = row.authorUserId !== null ? person(data, row.authorUserId) : null;
  const author: AuthorView = {
    kind: row.guestIdentityId !== null ? "guest" : who?.role === "client_reviewer" ? "client" : "member",
    name: deleted ? null : (who?.name ?? row.guestName),
    role: deleted ? null : (who?.role ?? null),
  };
  const annotations: AnnotationView[] = deleted
    ? []
    : row.annotations.map((a) => ({
        id: a.id,
        frame: a.frame,
        aspectRatio: a.aspectRatio,
        elements: a.elements,
      }));
  const mentions = deleted ? undefined : data.mentions.get(row.id);
  return {
    // Only where someone is named: a comment without is what it always was.
    ...(mentions ? { mentions } : {}),
    id: row.id,
    versionId: row.versionId,
    parentId: row.parentId,
    frame: deleted ? null : row.frame,
    frameEnd: deleted ? null : row.frameEnd,
    body: deleted ? null : row.body,
    plainText: deleted ? null : row.plainText,
    annotations,
    author,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: iso(row.resolvedAt),
    deleted,
  };
}
