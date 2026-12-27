/**
 * Mentions (CONVERSATIONS-PLAN §3). Who may be named is `loadMentionCandidates`, for the
 * list and for the submit alike. A mention gives no access: it is a name in the text and
 * a row that says who to tell.
 */
import { loadMentionCandidates, MEMBER_ROLES, shownName, type Actor, type MentionAuthor, type MentionSubject } from "@repo/authz";
import { and, asc, commentMentions, comments, eq, inArray, notifications, users, workspaceMembers, type ScopedRepository } from "@repo/db";
import { MENTION_CANDIDATES_LIMIT, type CommentAudience } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";

export interface Mentioned {
  readonly userId: string;
  readonly name: string;
}

/** One answer for an unknown id, a removed person and one who cannot see the comment. */
const notVisible = (message = "Someone you mentioned cannot see this comment. Remove the mention or change who can see it.") =>
  new ApiHttpError(422, "MENTION_NOT_VISIBLE", message);

/** These people, if every one of them may be named on a comment of this audience. Call inside the comment's transaction. */
export async function mentionable(
  tx: ScopedRepository,
  input: { by: MentionAuthor; subject: MentionSubject; audience: CommentAudience; ids: readonly string[] },
): Promise<Mentioned[]> {
  const wanted = [...new Set(input.ids)];
  if (wanted.length === 0) return [];
  const list = await loadMentionCandidates(tx, input.by, input.subject, input.audience);
  const names = new Map(list.map((one) => [one.userId, one.name]));
  return wanted.map((userId) => {
    const name = names.get(userId);
    if (name === undefined) throw notVisible();
    return { userId, name };
  });
}

/** The list a composer offers: by the start of the name. */
export async function mentionCandidates(repo: ScopedRepository, by: MentionAuthor, subject: MentionSubject, query: { audience: CommentAudience; q?: string }) {
  const start = query.q?.toLocaleLowerCase() ?? "";
  const list = await loadMentionCandidates(repo, by, subject, query.audience);
  return { candidates: list.filter((one) => one.name.toLocaleLowerCase().startsWith(start)).slice(0, MENTION_CANDIDATES_LIMIT) };
}

type Node = { type: "text"; text: string } | { type: "mention"; attrs: { userId: string } };

/**
 * The body as a one-paragraph document. Where the text says `@name` of a person mentioned,
 * a node stands that holds their id and never their name.
 */
export function mentionDoc(text: string, people: readonly Mentioned[]) {
  const unused = [...people].sort((a, b) => b.name.length - a.name.length);
  const content: Node[] = [];
  let from = 0;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at < from) continue;
    const found = unused.findIndex((one) => text.startsWith(one.name, at + 1) && !/^[\p{L}\p{N}_]/u.test(text.slice(at + 1 + one.name.length)));
    if (found === -1) continue;
    const [person] = unused.splice(found, 1);
    if (at > from) content.push({ type: "text", text: text.slice(from, at) });
    content.push({ type: "mention", attrs: { userId: person!.userId } });
    from = at + 1 + person!.name.length;
  }
  if (from < text.length) content.push({ type: "text", text: text.slice(from) });
  return { type: "doc", content: [{ type: "paragraph", content }] };
}

/** Names read beside their comment (`commentMentionList`), as they may be shown. */
export const shownMentions = (rows: readonly Mentioned[] | null) => rows?.map(({ userId, name }) => ({ userId, name: shownName(name) }));

/** Who each of these comments names, in one query. */
export async function mentionsOf(repo: ScopedRepository, commentIds: readonly string[]): Promise<ReadonlyMap<string, Mentioned[]>> {
  const found = new Map<string, Mentioned[]>();
  if (commentIds.length === 0) return found;
  const rows = await repo
    .select({ commentId: commentMentions.commentId, userId: commentMentions.userId, name: users.name })
    .from(commentMentions)
    .innerJoin(users, eq(users.id, commentMentions.userId))
    .where(inArray(commentMentions.commentId, [...commentIds]))
    .orderBy(asc(commentMentions.createdAt), asc(commentMentions.userId));
  for (const { commentId, userId, name } of rows) {
    const list = found.get(commentId) ?? [];
    list.push({ userId, name: shownName(name) });
    found.set(commentId, list);
  }
  return found;
}

/** What a comment route passes on: the ids, and the signed-in person naming them. */
export const mentionsBy = (authz: { actor: Actor }, ids: readonly string[] | undefined) =>
  ids && ids.length > 0 ? { ids, by: authz.actor as MentionAuthor } : undefined;

/** A comment's answer with its mentions; one that names nobody is as it was. */
export const withMentions = <T extends object>(wire: T, mentions: readonly Mentioned[] | undefined) =>
  mentions && mentions.length > 0 ? { ...wire, mentions } : wire;

/**
 * Before notes change audience (§3). To the client: everyone already named must be someone
 * a manager could name to the client. To the team: the client's people are no longer named.
 */
export async function mentionsForAudience(
  tx: ScopedRepository,
  input: { by: MentionAuthor; subject: MentionSubject; audience: CommentAudience; commentIds: readonly string[] },
): Promise<void> {
  const named = await mentionsOf(tx, input.commentIds);
  if (named.size === 0) return;
  const everyone = new Map([...named.values()].flat().map((one) => [one.userId, one.name]));
  if (input.audience === "client") {
    const may = new Set((await loadMentionCandidates(tx, input.by, input.subject, "client")).map((one) => one.userId));
    const unseen = [...everyone].flatMap(([userId, name]) => (may.has(userId) ? [] : name));
    if (unseen.length > 0) throw notVisible(`${unseen.join(", ")} cannot see this comment, so it cannot go to the client.`);
    return;
  }
  const team = await tx
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(inArray(workspaceMembers.userId, [...everyone.keys()]), inArray(workspaceMembers.role, [...MEMBER_ROLES])));
  const stay = new Set(team.map((row) => row.userId));
  for (const [commentId, mentions] of named) {
    const gone = mentions.filter((one) => !stay.has(one.userId)).map((one) => one.userId);
    if (gone.length === 0) continue;
    await tx.delete(commentMentions).where(and(eq(commentMentions.commentId, commentId), inArray(commentMentions.userId, gone)));
    // With their Inbox items, which hold the words.
    await tx
      .delete(notifications)
      .where(and(eq(notifications.targetType, "comment"), eq(notifications.targetId, commentId), eq(notifications.type, "mention"), inArray(notifications.userId, gone)));
    const [row] = await tx.select({ text: comments.plainText }).from(comments).where(eq(comments.id, commentId)).limit(1);
    await tx.update(comments).set({ body: mentionDoc(row!.text, mentions.filter((one) => stay.has(one.userId))) }).where(eq(comments.id, commentId));
  }
}
