/**
 * The message log (CONVERSATIONS-PLAN §2B to §5B). `channels` and `messages` are outside the lock
 * order (MASTER §5): a send reads what it points at first, then locks the channel alone, and judges
 * the sender and the named people again under that lock. No business row is held with it.
 */
import { authorize, shownName, type PolicyContext, type PolicyRefs, type ResourceRef } from "@repo/authz";
import { appendEvent } from "@repo/commands";
import {
  and,
  asc,
  atLeast,
  channelMembers,
  channels,
  chatChannelReaders,
  count,
  deliverables,
  desc,
  eq,
  generateId,
  gt,
  ilike,
  inArray,
  isNull,
  lt,
  messageMentions,
  messageReactions,
  messageReferences,
  messages,
  not,
  projects,
  storyboardFrames,
  unreadMessage,
  users,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { CLIENT_CHANNEL_EDIT_MS, MESSAGE_REFERENCES_LIMIT, type MessageReference, type WorkspaceRole } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { mentionDoc, type Mentioned } from "./mentions.js";

export const RATE_LIMIT = { messages: 20, windowMs: 10_000 } as const;

export type ChannelRow = typeof channels.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

const notFound = () => new ApiHttpError(404, "NOT_FOUND", "Not found.");
/** One answer for an unknown id, another workspace's and one who cannot read the channel. */
const mentionRefused = () => new ApiHttpError(422, "MENTION_NOT_VISIBLE", "Someone you mentioned cannot see this channel. Remove the mention.");
const referenceRefused = () => new ApiHttpError(422, "REFERENCE_NOT_VISIBLE", "Something you attached cannot be shown in this channel.");

export interface Person {
  readonly userId: string;
  readonly role: WorkspaceRole;
}

/** The team's and the client's common shape of a channel: nothing of `dmKey` or the counters. */
export const channelWire = (row: ChannelRow) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  kind: row.kind,
  name: row.name,
  description: row.description,
  isArchived: row.isArchived,
  projectId: row.projectId,
  // Which company a client channel is for: the team may hold one for each a project has had.
  ...(row.kind === "client" ? { clientId: row.clientId } : {}),
  createdById: row.createdById,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/**
 * Who `author` may name in a channel (§3A with the channel's readers as candidates). A client names
 * the managers, their colleagues and the team who have written here, never the rest of the team.
 */
export async function chatMentionCandidates(repo: ScopedRepository, channel: ChannelRow, author: Person) {
  let readers = await chatChannelReaders(repo, channel.id);
  if (author.role === "client_reviewer") {
    const wrote = new Set(
      (await repo.selectDistinct({ userId: messages.authorUserId }).from(messages).where(and(eq(messages.channelId, channel.id), isNull(messages.deletedAt)))).map((row) => row.userId),
    );
    readers = readers.filter((one) => one.role === "agency_owner" || one.role === "project_manager" || one.role === "client_reviewer" || wrote.has(one.userId));
  }
  return readers
    .filter((one) => one.userId !== author.userId)
    .map((one) => ({ userId: one.userId, name: shownName(one.name), role: one.role, kind: one.role === "client_reviewer" ? ("client" as const) : ("team" as const), fullName: one.name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}

async function mentioned(tx: ScopedRepository, channel: ChannelRow, author: Person, ids: readonly string[]): Promise<Mentioned[]> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  const names = new Map((await chatMentionCandidates(tx, channel, author)).map((one) => [one.userId, one.name]));
  return wanted.map((userId) => {
    const name = names.get(userId);
    if (name === undefined) throw mentionRefused();
    return { userId, name };
  });
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `body` mentions a person by "@Full Name" or "@First", as whole words:
 * "@Samantha" does not mention Sam, and "mail@sam" is not a mention.
 */
export const mentionsPerson = (body: string, name: string): boolean => {
  const first = name.split(" ")[0] ?? name;
  const options = [name, ...(first.length >= 2 && first !== name ? [first] : [])];
  return options.some((option) => new RegExp(`(?<![\\p{L}\\p{N}_])@${escapeRegExp(option)}(?![\\p{L}\\p{N}_])`, "iu").test(body));
};

/** For a sender that picks from no list (CV0): the readers of the channel its text names. */
async function namedIn(tx: ScopedRepository, channel: ChannelRow, author: Person, body: string): Promise<Mentioned[]> {
  if (channel.kind === "dm" || channel.kind === "client" || !body.includes("@")) return [];
  return (await chatMentionCandidates(tx, channel, author))
    .filter((one) => mentionsPerson(body, one.fullName))
    .map(({ userId, name }) => ({ userId, name }))
    .sort((a, b) => a.userId.localeCompare(b.userId));
}

type ReferenceRow = typeof messageReferences.$inferInsert;
type Stored = Omit<ReferenceRow, "workspaceId" | "messageId" | "ordinal">;

/** What `view` is asked of, as the resolver asks it (`routes/references.ts`). */
function viewed(ref: MessageReference, boardOf: ReadonlyMap<string, string>): ResourceRef[] {
  switch (ref.kind) {
    case "task":
      return [{ kind: "task", id: ref.id }];
    case "comment":
      return [{ kind: "comment", id: ref.id }];
    case "project_file":
      return [{ kind: "project_file", id: ref.id }];
    case "deliverable":
      return [{ kind: "deliverable", id: ref.id }, ...(ref.versionId ? [{ kind: "version" as const, id: ref.versionId }] : [])];
    case "script":
      return [{ kind: "script", id: ref.id }];
    case "storyboard_frame":
      return [{ kind: "storyboard", id: boardOf.get(ref.id) ?? "" }];
  }
}

export type LoadPolicy = (refs: PolicyRefs) => Promise<PolicyContext>;

async function frameBoards(repo: ScopedRepository, refs: readonly { kind: string; id: string }[]) {
  const ids = refs.filter((ref) => ref.kind === "storyboard_frame").map((ref) => ref.id);
  const rows = ids.length === 0 ? [] : await repo.select({ id: storyboardFrames.id, storyboardId: storyboardFrames.storyboardId }).from(storyboardFrames).where(inArray(storyboardFrames.id, ids));
  return new Map(rows.map((row) => [row.id, row.storyboardId]));
}

/** For each reference, whether the reader may view what it points at: one load for all of them. */
async function viewable(repo: ScopedRepository, load: LoadPolicy, refs: readonly MessageReference[]) {
  const boardOf = await frameBoards(repo, refs);
  const resources = refs.map((ref) => viewed(ref, boardOf));
  const idsOf = (kind: ResourceRef["kind"]) => [...new Set(resources.flat().filter((one) => one.kind === kind).map((one) => one.id))];
  const policy = await load({
    taskIds: idsOf("task"),
    commentIds: idsOf("comment"),
    projectFileIds: idsOf("project_file"),
    deliverableIds: idsOf("deliverable"),
    versionIds: idsOf("version"),
    scriptIds: idsOf("script"),
    storyboardIds: idsOf("storyboard"),
  });
  return { boardOf, may: resources.map((own) => own.every((resource) => authorize(policy, resource, "view").allow)) };
}

/**
 * What a client channel may show of videos (§3B): a live, unarchived video of the channel's own
 * project with a ready, client-visible version, and that very version when one is named.
 */
async function clientShown(repo: ScopedRepository, channel: ChannelRow, refs: readonly { id: string; versionId?: string }[]) {
  const ids = [...new Set(refs.map((ref) => ref.id))];
  const rows =
    ids.length === 0 || channel.projectId === null
      ? []
      : await repo
          .select({ id: deliverables.id, name: deliverables.name, versionId: versions.id, versionNumber: versions.versionNumber })
          .from(deliverables)
          .innerJoin(versions, eq(versions.deliverableId, deliverables.id))
          .where(
            and(
              inArray(deliverables.id, ids),
              eq(deliverables.projectId, channel.projectId),
              isNull(deliverables.deletedAt),
              eq(deliverables.isArchived, false),
              isNull(versions.deletedAt),
              eq(versions.isClientVisible, true),
              eq(versions.processingStatus, "ready"),
            ),
          );
  return (ref: { id: string; versionId?: string }) => rows.find((row) => row.id === ref.id && (ref.versionId === undefined || row.versionId === ref.versionId));
}

/** The rows to store, if the sender may view each target and, in a client channel, the client may too. */
async function referenceRows(repo: ScopedRepository, load: LoadPolicy, channel: ChannelRow, refs: readonly MessageReference[]): Promise<Stored[]> {
  if (refs.length === 0) return [];
  if (refs.length > MESSAGE_REFERENCES_LIMIT) throw referenceRefused();
  let boardOf: ReadonlyMap<string, string> = new Map();
  if (channel.kind === "client") {
    const shown = await clientShown(repo, channel, refs);
    if (!refs.every((ref) => ref.kind === "deliverable" && shown(ref) !== undefined)) throw referenceRefused();
  } else {
    const checked = await viewable(repo, load, refs);
    if (checked.may.includes(false)) throw referenceRefused();
    boardOf = checked.boardOf;
  }
  return refs.map((ref): Stored => {
    switch (ref.kind) {
      case "task":
        return { kind: ref.kind, taskId: ref.id };
      case "comment":
        return { kind: ref.kind, commentId: ref.id };
      case "project_file":
        return { kind: ref.kind, projectFileId: ref.id };
      case "deliverable":
        return { kind: ref.kind, deliverableId: ref.id, versionId: ref.versionId ?? null, frame: ref.versionId ? (ref.frame ?? null) : null };
      case "script":
        return { kind: ref.kind, scriptId: ref.id, scriptBlockId: ref.blockId ?? null };
      case "storyboard_frame":
        return { kind: ref.kind, storyboardId: boardOf.get(ref.id)!, storyboardFrameId: ref.id };
    }
  });
}

/** A stored row as the ids it was sent with. */
function sentAs(row: typeof messageReferences.$inferSelect): MessageReference {
  switch (row.kind) {
    case "task":
      return { kind: row.kind, id: row.taskId! };
    case "comment":
      return { kind: row.kind, id: row.commentId! };
    case "project_file":
      return { kind: row.kind, id: row.projectFileId! };
    case "deliverable":
      return { kind: row.kind, id: row.deliverableId!, ...(row.versionId ? { versionId: row.versionId } : {}), ...(row.frame === null ? {} : { frame: row.frame }) };
    case "script":
      return { kind: row.kind, id: row.scriptId!, ...(row.scriptBlockId ? { blockId: row.scriptBlockId } : {}) };
    case "storyboard_frame":
      return { kind: row.kind, id: row.storyboardFrameId! };
  }
}

export interface SendInput {
  readonly channelId: string;
  readonly author: Person;
  readonly body: string;
  readonly threadParentId?: string;
  readonly clientMessageId?: string;
  readonly mentions?: readonly string[];
  readonly references?: readonly MessageReference[];
}

/** The channel row locked, with the sender still one of its readers and nothing closed. */
async function lockedForWriting(tx: ScopedRepository, channelId: string, userId: string): Promise<ChannelRow> {
  const [channel] = await tx.select().from(channels).where(eq(channels.id, channelId)).for("no key update").limit(1);
  if (!channel || (await chatChannelReaders(tx, channelId, { userIds: [userId] })).length === 0) throw notFound();
  const archivedProject =
    channel.projectId !== null &&
    (await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, channel.projectId), eq(projects.status, "archived"))).limit(1)).length > 0;
  // Moved to another company, or archived, between the route's decision and the lock: as `authorize` answers it.
  if (channel.kind === "client") {
    const [project] = await tx.select({ clientId: projects.clientId }).from(projects).where(eq(projects.id, channel.projectId!)).limit(1);
    if (project?.clientId !== channel.clientId) throw new ApiHttpError(409, "CHANNEL_COMPANY_CHANGED", "This project is now another company's. This channel is read-only.");
  }
  if (channel.isArchived || archivedProject) throw new ApiHttpError(409, "CONFLICT", "This channel takes no new messages.");
  return channel;
}

export async function sendMessage(repo: ScopedRepository, load: LoadPolicy, channel: ChannelRow, input: SendInput) {
  const references = await referenceRows(repo, load, channel, input.references ?? []);
  return repo.transaction(async (tx) => {
    const locked = await lockedForWriting(tx, channel.id, input.author.userId);
    if (input.clientMessageId !== undefined) {
      const [sent] = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.channelId, locked.id), eq(messages.authorUserId, input.author.userId), eq(messages.clientMessageId, input.clientMessageId)))
        .limit(1);
      if (sent) return { row: sent, created: false, mentions: [] as Mentioned[] };
    }
    // Counted under the channel lock, so parallel sends cannot pass it together.
    const [recent] = await tx
      .select({ sent: count() })
      .from(messages)
      .where(and(eq(messages.channelId, locked.id), eq(messages.authorUserId, input.author.userId), gt(messages.createdAt, new Date(Date.now() - RATE_LIMIT.windowMs))));
    if (Number(recent!.sent) >= RATE_LIMIT.messages) throw new ApiHttpError(429, "RATE_LIMITED", "You are sending messages too quickly.");
    if (input.threadParentId) {
      const [parent] = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, input.threadParentId), eq(messages.channelId, locked.id), isNull(messages.deletedAt)))
        .limit(1);
      if (!parent) throw new ApiHttpError(404, "THREAD_PARENT_NOT_FOUND", "The parent message is not available in this channel.");
    }
    const people = input.mentions === undefined ? await namedIn(tx, locked, input.author, input.body) : await mentioned(tx, locked, input.author, input.mentions);
    // The time is taken under the lock too, so that `created_at` and `seq` agree.
    const now = new Date();
    const [row] = await tx
      .insert(messages)
      .values({
        id: generateId(),
        channelId: locked.id,
        authorUserId: input.author.userId,
        threadParentId: input.threadParentId ?? null,
        body: input.body,
        bodyJson: mentionDoc(input.body, people),
        clientMessageId: input.clientMessageId ?? null,
        attachments: [],
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (people.length > 0) await tx.insert(messageMentions).values(people.map((one) => ({ messageId: row!.id, userId: one.userId })));
    if (references.length > 0) await tx.insert(messageReferences).values(references.map((ref, ordinal) => ({ ...ref, messageId: row!.id, ordinal })));
    if (locked.kind === "dm" || people.length > 0) {
      await appendEvent(tx, {
        type: "chat.message_created",
        aggregate: { id: row!.id, seq: 0 },
        actor: { kind: input.author.role === "client_reviewer" ? "client" : "member", id: input.author.userId },
        payload: { messageId: row!.id, channelId: locked.id, mentionedUserIds: people.map((one) => one.userId) },
      });
    }
    return { row: row!, created: true, mentions: people };
  });
}

export async function editMessage(repo: ScopedRepository, channel: ChannelRow, message: MessageRow, author: Person, input: { body: string; mentions?: readonly string[] }) {
  if (channel.kind === "client" && Date.now() - message.createdAt.getTime() > CLIENT_CHANNEL_EDIT_MS) {
    throw new ApiHttpError(409, "EDIT_WINDOW_CLOSED", "A message the client has read can be changed for 15 minutes.");
  }
  return repo.transaction(async (tx) => {
    const locked = await lockedForWriting(tx, channel.id, author.userId);
    const before = await tx.select({ userId: messageMentions.userId, name: users.name }).from(messageMentions).innerJoin(users, eq(users.id, messageMentions.userId)).where(eq(messageMentions.messageId, message.id));
    const people = input.mentions === undefined ? before.map((one) => ({ userId: one.userId, name: shownName(one.name) })) : await mentioned(tx, locked, author, input.mentions);
    const now = new Date();
    const [row] = await tx
      .update(messages)
      .set({ body: input.body, bodyJson: mentionDoc(input.body, people), editedAt: now, updatedAt: now })
      .where(and(eq(messages.id, message.id), isNull(messages.deletedAt)))
      .returning();
    if (!row) throw notFound();
    if (input.mentions !== undefined) {
      await tx.delete(messageMentions).where(eq(messageMentions.messageId, row.id));
      if (people.length > 0) await tx.insert(messageMentions).values(people.map((one) => ({ messageId: row.id, userId: one.userId })));
      const added = people.filter((one) => !before.some((old) => old.userId === one.userId)).map((one) => one.userId);
      if (added.length > 0) {
        await appendEvent(tx, {
          type: "chat.message_created",
          aggregate: { id: row.id, seq: 0 },
          actor: { kind: author.role === "client_reviewer" ? "client" : "member", id: author.userId },
          payload: { messageId: row.id, channelId: locked.id, mentionedUserIds: added },
        });
      }
    }
    return { row, mentions: people };
  });
}

/** Never goes back, and never past the last message. */
export async function markRead(repo: ScopedRepository, channel: ChannelRow, userId: string, seq: number | undefined) {
  const upTo = Math.min(seq ?? channel.lastSeq, channel.lastSeq);
  const now = new Date();
  const [mine] = await repo
    .insert(channelMembers)
    .values({ id: generateId(), channelId: channel.id, userId, lastReadAt: now, lastReadSeq: upTo })
    .onConflictDoUpdate({
      target: [channelMembers.channelId, channelMembers.userId],
      set: { lastReadAt: now, lastReadSeq: atLeast(channelMembers.lastReadSeq, upTo) },
    })
    .returning({ lastReadSeq: channelMembers.lastReadSeq });
  return { lastReadAt: now.toISOString(), lastReadSeq: mine!.lastReadSeq };
}

/** Where each of these channels stands for one reader, in two queries. */
export async function readState(repo: ScopedRepository, userId: string, channelIds: readonly string[]) {
  const marks = new Map<string, number>();
  const unread = new Map<string, number>();
  if (channelIds.length > 0) {
    const rows = await repo
      .select({ channelId: channelMembers.channelId, lastReadSeq: channelMembers.lastReadSeq })
      .from(channelMembers)
      .where(and(eq(channelMembers.userId, userId), inArray(channelMembers.channelId, [...channelIds])));
    for (const row of rows) marks.set(row.channelId, row.lastReadSeq);
    const counted = await repo
      .select({ channelId: messages.channelId, unread: count() })
      .from(messages)
      .leftJoin(channelMembers, and(eq(channelMembers.channelId, messages.channelId), eq(channelMembers.userId, userId)))
      .where(and(inArray(messages.channelId, [...channelIds]), isNull(messages.deletedAt), not(eq(messages.authorUserId, userId)), unreadMessage()))
      .groupBy(messages.channelId);
    for (const row of counted) unread.set(row.channelId, Number(row.unread));
  }
  return { marks, unread };
}

export interface PageQuery {
  readonly limit: number;
  readonly before?: number;
  readonly after?: number;
  readonly around?: number;
  /** The older cursor: a message id, whose place is looked up. */
  readonly beforeId?: string;
  readonly q?: string;
}

/** A page by `seq`, oldest first. Asked by `seq`, tombstones are included, so a reader can take a message away. */
export async function pageMessages(repo: ScopedRepository, channelId: string, query: PageQuery) {
  const bySeq = query.before !== undefined || query.after !== undefined || query.around !== undefined;
  let before = query.before;
  if (query.beforeId !== undefined) {
    const [at] = await repo.select({ seq: messages.seq }).from(messages).where(and(eq(messages.channelId, channelId), eq(messages.id, query.beforeId))).limit(1);
    before = at?.seq ?? 0;
  }
  const base = and(
    eq(messages.channelId, channelId),
    bySeq ? undefined : isNull(messages.deletedAt),
    query.q ? and(isNull(messages.deletedAt), ilike(messages.body, `%${query.q.replace(/[\\%_]/g, "\\$&")}%`)) : undefined,
  );
  const page = (where: ReturnType<typeof and>, order: ReturnType<typeof asc>, limit: number) =>
    repo.select().from(messages).where(and(base, where)).orderBy(order).limit(limit);
  if (query.after !== undefined) {
    const rows = await page(gt(messages.seq, query.after), asc(messages.seq), query.limit + 1);
    return { rows: rows.slice(0, query.limit), hasMore: rows.length > query.limit };
  }
  if (query.around !== undefined) {
    const half = Math.floor(query.limit / 2);
    const older = await page(lt(messages.seq, query.around), desc(messages.seq), half + 1);
    const newer = await page(gt(messages.seq, query.around - 1), asc(messages.seq), query.limit - half);
    return { rows: [...older.slice(0, half).reverse(), ...newer], hasMore: older.length > half };
  }
  const rows = await page(before === undefined ? undefined : lt(messages.seq, before), desc(messages.seq), query.limit + 1);
  return { rows: rows.slice(0, query.limit).reverse(), hasMore: rows.length > query.limit };
}

/** What stands beside the messages of a page, in a fixed number of queries. */
async function besides(repo: ScopedRepository, viewerId: string, rows: readonly MessageRow[]) {
  const ids = rows.map((row) => row.id);
  const reactions = new Map<string, Map<string, { count: number; reactedByMe: boolean }>>();
  const mentions = new Map<string, Mentioned[]>();
  const references = new Map<string, (typeof messageReferences.$inferSelect)[]>();
  const replies = new Map<string, number>();
  const authors = new Map<string, { name: string; role: WorkspaceRole | null }>();
  if (ids.length === 0) return { reactions, mentions, references, replies, authors };
  for (const row of await repo.select().from(messageReactions).where(inArray(messageReactions.messageId, ids)).orderBy(asc(messageReactions.createdAt), asc(messageReactions.id))) {
    const own = reactions.get(row.messageId) ?? new Map<string, { count: number; reactedByMe: boolean }>();
    const seen = own.get(row.emoji) ?? { count: 0, reactedByMe: false };
    own.set(row.emoji, { count: seen.count + 1, reactedByMe: seen.reactedByMe || row.userId === viewerId });
    reactions.set(row.messageId, own);
  }
  const named = await repo
    .select({ messageId: messageMentions.messageId, userId: messageMentions.userId, name: users.name })
    .from(messageMentions)
    .innerJoin(users, eq(users.id, messageMentions.userId))
    .where(inArray(messageMentions.messageId, ids))
    .orderBy(asc(messageMentions.createdAt), asc(messageMentions.userId));
  for (const { messageId, userId, name } of named) mentions.set(messageId, [...(mentions.get(messageId) ?? []), { userId, name: shownName(name) }]);
  for (const row of await repo.select().from(messageReferences).where(inArray(messageReferences.messageId, ids)).orderBy(asc(messageReferences.ordinal))) {
    references.set(row.messageId, [...(references.get(row.messageId) ?? []), row]);
  }
  const answered = await repo
    .select({ parent: messages.threadParentId, replies: count() })
    .from(messages)
    .where(and(inArray(messages.threadParentId, ids), isNull(messages.deletedAt)))
    .groupBy(messages.threadParentId);
  for (const row of answered) replies.set(row.parent!, Number(row.replies));
  // From the messages: `users` alone is no tenant's table, and an author may have left.
  const people = await repo
    .selectDistinct({ userId: users.id, name: users.name, role: workspaceMembers.role })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.userId, users.id), eq(workspaceMembers.workspaceId, messages.workspaceId)))
    .where(inArray(messages.id, ids));
  for (const row of people) authors.set(row.userId, { name: row.name, role: row.role });
  return { reactions, mentions, references, replies, authors };
}

const reactionList = (own: Map<string, { count: number; reactedByMe: boolean }> | undefined) => [...(own ?? [])].map(([emoji, info]) => ({ emoji, ...info }));

/**
 * The team's view. A reference the reader may not view is `{ available: false }` and nothing else.
 * `seq`, and mentions and references where there are any, are what 0031 added.
 */
export async function staffMessages(repo: ScopedRepository, load: LoadPolicy, viewerId: string, rows: readonly MessageRow[]) {
  const beside = await besides(repo, viewerId, rows);
  const all = [...beside.references.values()].flat();
  const { may } = all.length === 0 ? { may: [] } : await viewable(repo, load, all.map(sentAs));
  const shown = new Map(all.map((row, at) => [row, may[at] ? { available: true as const, ...sentAs(row) } : { available: false as const }]));
  return rows.map((row) => {
    const gone = row.deletedAt !== null;
    const mentions = beside.mentions.get(row.id);
    const references = beside.references.get(row.id);
    return {
      id: row.id,
      channelId: row.channelId,
      authorUserId: row.authorUserId,
      authorName: beside.authors.get(row.authorUserId)?.name ?? "",
      threadParentId: row.threadParentId,
      body: gone ? null : row.body,
      // What browsers once sent here is shown to nobody (Invariant 16).
      attachments: [] as never[],
      isPinned: row.isPinned,
      editedAt: row.editedAt,
      createdAt: row.createdAt,
      reactions: gone ? [] : reactionList(beside.reactions.get(row.id)),
      replyCount: beside.replies.get(row.id) ?? 0,
      seq: row.seq,
      ...(gone ? { deleted: true as const } : {}),
      ...(!gone && mentions ? { mentions } : {}),
      ...(!gone && references ? { references: references.map((ref) => shown.get(ref)!) } : {}),
    };
  });
}

/**
 * Client Chat's own projection (§3B): the team are a name and "team", never an id or an address;
 * a mention is a name; a video is shown only while the client may open it.
 */
export async function clientMessages(repo: ScopedRepository, channel: ChannelRow, viewerId: string, rows: readonly MessageRow[]) {
  const beside = await besides(repo, viewerId, rows);
  const videos = [...beside.references.values()].flat().filter((row) => row.kind === "deliverable");
  const shown = await clientShown(repo, channel, videos.map((row) => ({ id: row.deliverableId! })));
  return rows.map((row) => {
    const gone = row.deletedAt !== null;
    const author = beside.authors.get(row.authorUserId);
    return {
      id: row.id,
      channelId: row.channelId,
      seq: row.seq,
      threadParentId: row.threadParentId,
      body: gone ? null : row.body,
      deleted: gone,
      author: {
        name: shownName(author?.name ?? ""),
        // One who has left the workspace has no side any more: they may have been a colleague of the client's.
        kind: !author?.role ? ("former" as const) : author.role === "client_reviewer" ? ("client" as const) : ("team" as const),
        isMine: row.authorUserId === viewerId,
      },
      mentions: gone ? [] : (beside.mentions.get(row.id) ?? []).map(({ name }) => ({ name })),
      references: gone
        ? []
        : (beside.references.get(row.id) ?? []).map((ref) => {
            const video = ref.kind === "deliverable" ? shown({ id: ref.deliverableId!, ...(ref.versionId ? { versionId: ref.versionId } : {}) }) : undefined;
            if (!video) return { available: false as const };
            return {
              available: true as const,
              kind: "deliverable" as const,
              id: video.id,
              name: video.name,
              ...(ref.versionId ? { versionId: video.versionId, versionNumber: video.versionNumber } : {}),
              ...(ref.frame === null ? {} : { frame: ref.frame }),
            };
          }),
      reactions: gone ? [] : reactionList(beside.reactions.get(row.id)),
      replyCount: beside.replies.get(row.id) ?? 0,
      editedAt: row.editedAt,
      createdAt: row.createdAt,
    };
  });
}
