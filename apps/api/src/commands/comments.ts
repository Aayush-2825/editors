/**
 * F4 comment/annotate. The audience is decided here and nowhere else (D9):
 * staff top level is internal unless a PM or owner picks otherwise, clients and
 * guests write to the client audience, and replies inherit their parent's.
 * Replies are one level deep. A comment is about a subject: a version of a video or of a script;
 * or a task (0024) or the live draft of a script (0027), whose comments are the team's own and
 * always internal.
 */
import {
  and,
  auditLogs,
  commentMentions,
  comments,
  deliverables,
  eq,
  generateId,
  inArray,
  isNotNull,
  isNull,
  or,
  publishedScriptVersion,
  scripts,
  scriptVersions,
  tasks,
  versionOpenedNow,
  versionOpenedSinceComment,
  commentAuthorLeftOutside,
  versionOpeningDue,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { MentionAuthor } from "@repo/authz";
import { appendEvent } from "@repo/commands";
import type { CommentAudience } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { guestIdentityFor } from "./guests.js";
import { mentionable, mentionDoc, mentionsForAudience } from "./mentions.js";
import { versionGone as videoGone } from "./deliverables.js";
import { scriptArchived, versionGone } from "./scripts.js";
import type { AuditSource } from "./support.js";

export type CommentAuthor =
  | { kind: "staff"; userId: string; mayChooseAudience: boolean }
  | { kind: "client"; userId: string }
  | { kind: "guest"; shareLinkId: string; email: string; name: string };

interface CommentText {
  readonly body: string;
  readonly parentId?: string | null;
  /** People named in the text, and who is naming them. A guest names nobody. */
  readonly mentions?: { readonly ids: readonly string[]; readonly by: MentionAuthor };
  /** Opens the team's thread about this note of the client's (CONVERSATIONS-PLAN §3). */
  readonly about?: string;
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
  /** Seeded history tells nobody. */
  readonly silent?: boolean;
}

export interface TaskComment extends CommentText {
  readonly subject: { readonly kind: "task"; readonly id: string };
  readonly author: Extract<CommentAuthor, { kind: "staff" }>;
}

export interface ScriptComment extends CommentText {
  readonly subject: {
    readonly kind: "script";
    readonly id: string;
    /** The block it stands beside. Not looked up: the document changes while people write. */
    readonly blockId: string;
  };
  readonly author: Extract<CommentAuthor, { kind: "staff" }>;
}

/** On a published version: its document is fixed, so the caller has looked the block up in what the author is shown. */
export interface ScriptVersionComment extends CommentText {
  readonly subject: { readonly kind: "script_version"; readonly id: string; readonly scriptId: string; readonly blockId: string | null };
  readonly author: CommentAuthor;
  readonly requestedAudience?: CommentAudience;
}

export type CreateCommentInput = VersionComment | TaskComment | ScriptComment | ScriptVersionComment;
const SUBJECT_COLUMN = { version: comments.versionId, task: comments.taskId, script: comments.scriptId, script_version: comments.scriptVersionId };

/** Who reads a new thread on a version (D9). */
const audienceOf = ({ author, requestedAudience }: VersionComment | ScriptVersionComment): CommentAudience =>
  author.kind !== "staff" ? "client" : ((author.mayChooseAudience ? requestedAudience : undefined) ?? "internal");

/** What only a comment on a version has: a frame of a video, and an audience to choose. */
function placeOf(input: CreateCommentInput): { frame: number | null; audience: CommentAudience } {
  if (input.subject.kind === "script_version") return { frame: null, audience: audienceOf(input as ScriptVersionComment) };
  if (input.subject.kind !== "version") return { frame: null, audience: "internal" };
  const { subject, frame } = input as VersionComment;
  const last = subject.durationFrames;
  if (frame !== null && last !== undefined && last !== null && frame > last) {
    throw new ApiHttpError(422, "FRAME_OUT_OF_RANGE", `Frame ${frame} is past the end of the video.`);
  }
  return { frame, audience: audienceOf(input as VersionComment) };
}

/**
 * Holds the script, so that the version is neither hidden nor archived before the note commits,
 * and looks again at what it is by now.
 */
async function holdScriptVersion(tx: ScopedRepository, { subject, author }: ScriptVersionComment): Promise<void> {
  const [script] = await tx.select({ archivedAt: scripts.archivedAt }).from(scripts).where(and(eq(scripts.id, subject.scriptId), isNull(scripts.deletedAt))).for("share");
  const [version] = await tx
    .select({ isClientVisible: scriptVersions.isClientVisible })
    .from(scriptVersions)
    .where(and(eq(scriptVersions.id, subject.id), eq(scriptVersions.scriptId, subject.scriptId), publishedScriptVersion()));
  if (!script || !version) throw versionGone();
  if (author.kind !== "staff" && (script.archivedAt !== null || !version.isClientVisible)) throw versionGone();
  if (script.archivedAt !== null) throw scriptArchived();
}

/**
 * The note a team thread is about, held for update: the client reads it, and no thread
 * is about it yet. Two who ask at once queue here, and the second finds the first's.
 */
async function holdClientNote(tx: ScopedRepository, subject: CreateCommentInput["subject"], noteId: string) {
  if (subject.kind === "version") await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, subject.id)).for("share");
  const [note] = await tx
    .select({ audience: comments.audience, frame: comments.frame, scriptBlockId: comments.scriptBlockId })
    .from(comments)
    .where(and(eq(comments.id, noteId), eq(SUBJECT_COLUMN[subject.kind], subject.id), isNull(comments.deletedAt)))
    .for("update");
  if (!note) throw commentNotFound();
  if (note.audience !== "client") {
    throw new ApiHttpError(409, "NOT_CLIENT_COMMENT", "Only a note the client can read has a team thread.");
  }
  const [thread] = await tx.select({ id: comments.id }).from(comments).where(and(eq(comments.aboutCommentId, noteId), isNull(comments.deletedAt))).limit(1);
  if (thread) throw new ApiHttpError(409, "THREAD_EXISTS", "This note already has a team thread.");
  return note;
}

/** As `holdScriptVersion`, for a video: what a client writes on must be theirs to see by now. */
async function assertStillShown(tx: ScopedRepository, versionId: string): Promise<void> {
  const [shown] = await tx
    .select({ id: versions.id })
    .from(versions)
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .where(and(eq(versions.id, versionId), eq(versions.isClientVisible, true), isNull(versions.deletedAt), eq(deliverables.isArchived, false)));
  if (!shown) throw videoGone();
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
  const { subject, author, about } = input;
  const authorUserId = author.kind === "guest" ? null : author.userId;
  const place = placeOf(input);

  return repo.transaction(async (tx) => {
    // Locks (MASTER §5): guest identity → script, version or task → the parent, whose audience a manager may be changing.
    const guest = author.kind === "guest" ? await guestIdentityFor(tx, tx.workspaceId, author) : null;
    let inherited: CommentAudience | undefined;
    const named = input.mentions?.ids.length ? input.mentions : undefined;
    // Who sees a version is asked below: hidden meanwhile, its client may not be named (§4).
    if (named && subject.kind === "version") {
      await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, subject.id)).for("share");
      if (author.kind !== "staff") await assertStillShown(tx, subject.id);
    }
    if (subject.kind === "task") {
      const [task] = await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, subject.id)).for("key share");
      if (!task) throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
    }
    if (subject.kind === "script") {
      const [script] = await tx.select({ id: scripts.id }).from(scripts).where(and(eq(scripts.id, subject.id), isNull(scripts.deletedAt))).for("key share");
      if (!script) throw new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
    }
    if (subject.kind === "script_version") await holdScriptVersion(tx, input as ScriptVersionComment);
    // As an audience change locks them: the version, then the note.
    const note = about === undefined ? undefined : await holdClientNote(tx, subject, about);
    if (input.parentId) {
      // Named people already hold the version.
      if (subject.kind === "version" && !named) await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, subject.id)).for("key share");
      const [parent] = await tx
        .select({ audience: comments.audience, parentId: comments.parentId })
        .from(comments)
        .where(
          and(
            eq(comments.id, input.parentId),
            eq(SUBJECT_COLUMN[subject.kind], subject.id),
            isNull(comments.deletedAt),
          ),
        )
        .limit(1)
        .for("share");
      // Clients and guests cannot see internal comments, so cannot reply to one.
      if (!parent || (author.kind !== "staff" && parent.audience !== "client")) {
        throw new ApiHttpError(404, "COMMENT_NOT_FOUND", "Parent comment not found.");
      }
      if (parent.parentId) {
        throw new ApiHttpError(422, "REPLY_DEPTH", "Reply to the first comment of the thread.");
      }
      inherited = parent.audience;
    }

    const audience = note ? "internal" : (inherited ?? place.audience);
    const people = named ? await mentionable(tx, { by: named.by, subject, audience, ids: named.ids }) : [];

    const [comment] = await tx
      .insert(comments)
      .values({
        id: generateId(),
        workspaceId: tx.workspaceId,
        versionId: subject.kind === "version" ? subject.id : null,
        taskId: subject.kind === "task" ? subject.id : null,
        scriptId: subject.kind === "script" ? subject.id : subject.kind === "script_version" ? subject.scriptId : null,
        scriptVersionId: subject.kind === "script_version" ? subject.id : null,
        scriptBlockId: note ? note.scriptBlockId : subject.kind === "script" || subject.kind === "script_version" ? subject.blockId : null,
        aboutCommentId: about ?? null,
        parentId: input.parentId ?? null,
        authorUserId,
        guestIdentityId: guest?.id ?? null,
        guestName: author.kind === "guest" ? author.name : null,
        frame: note ? note.frame : place.frame,
        body: people.length > 0 ? mentionDoc(input.body, people) : toRichText(input.body),
        plainText: input.body,
        audience,
      })
      .returning();

    if (people.length > 0) await tx.insert(commentMentions).values(people.map(({ userId }) => ({ workspaceId: tx.workspaceId, commentId: comment!.id, userId })));
    const mentionedUserIds = people.map(({ userId }) => userId);
    if (subject.kind === "version" && !(input as VersionComment).silent) await announce(tx, comment!, author, mentionedUserIds);
    if (mentionedUserIds.length > 0 && author.kind !== "guest") {
      await appendEvent(tx, {
        type: "comment.mentioned",
        aggregate: { id: comment!.id, seq: 0 },
        actor: { kind: author.kind === "client" ? "client" : "member", id: author.userId },
        payload: { commentId: comment!.id, mentionedUserIds },
      });
    }
    return { comment: comment!, mentions: people };
  });
}

/** Tells the outbox. A guest's comment and one on a task or a script notify nobody this way, so they have no event. */
async function announce(tx: ScopedRepository, comment: typeof comments.$inferSelect, author: CommentAuthor, mentionedUserIds: string[]): Promise<void> {
  if (author.kind === "guest" || comment.versionId === null) return;
  const [video] = await tx
    .select({ id: deliverables.id, projectId: deliverables.projectId })
    .from(versions)
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .where(eq(versions.id, comment.versionId))
    .limit(1);
  await appendEvent(tx, {
    type: "comment.created",
    aggregate: { id: comment.id, seq: 0 },
    actor: { kind: author.kind === "client" ? "client" : "member", id: author.userId },
    payload: {
      commentId: comment.id,
      versionId: comment.versionId,
      deliverableId: video!.id,
      projectId: video!.projectId,
      audience: comment.audience,
      parentId: comment.parentId,
      ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
    },
  });
}

/**
 * Notes, before a client or guest is shown them, that these versions were opened
 * outside. Not a change of a version: `row_version` stays. Locks the deliverables
 * first, as every command on a version does (MASTER §5).
 */
export async function noteVersionsOpened(repo: ScopedRepository, versionIds: readonly string[]): Promise<void> {
  if (versionIds.length === 0) return;
  const due = and(inArray(versions.id, [...versionIds]), eq(versions.isClientVisible, true), versionOpeningDue());
  const stale = await repo.select({ id: versions.id, deliverableId: versions.deliverableId }).from(versions).where(due);
  if (stale.length === 0) return;
  await repo.transaction(async (tx) => {
    const above = stale.map((row) => row.deliverableId);
    await tx.select({ id: deliverables.id }).from(deliverables).where(inArray(deliverables.id, above)).orderBy(deliverables.id).for("key share");
    const locked = await tx.select({ id: versions.id }).from(versions).where(due).orderBy(versions.id).for("no key update");
    if (locked.length === 0) return;
    await tx.update(versions).set({ externalOpenedAt: versionOpenedNow() }).where(inArray(versions.id, locked.map((row) => row.id)));
  });
}

const commentNotFound = () => new ApiHttpError(404, "COMMENT_NOT_FOUND", "Comment not found.");

/**
 * Moves a note between the team and the client (Q7). To the client: the note and
 * the replies named with it; a reply alone only under a note the client reads.
 * Back: the note with every reply, unless someone outside wrote one of them or has
 * opened the version since. When a script was opened is not written down, so a note on one
 * never goes back. Setting what is set changes nothing.
 *
 * Whoever is named must still fit the new audience (`mentionsForAudience`).
 *
 * Locks (MASTER §5): version (or script) FOR SHARE, which an opening waits for → the first note
 * of the thread → its replies.
 */
export async function changeCommentAudience(
  repo: ScopedRepository,
  input: { commentId: string; audience: CommentAudience; replyIds: readonly string[]; audit: AuditSource; by: MentionAuthor },
): Promise<void> {
  const { commentId, audience, audit } = input;
  await repo.transaction(async (tx) => {
    const [found] = await tx.select({ versionId: comments.versionId, scriptId: comments.scriptId, scriptVersionId: comments.scriptVersionId, parentId: comments.parentId }).from(comments).where(eq(comments.id, commentId)).limit(1);
    if (!found || (found.versionId === null && found.scriptVersionId === null)) throw commentNotFound();
    const { versionId, scriptVersionId } = found;
    if (versionId !== null) await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).for("share");
    else await tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.id, found.scriptId!)).for("share");
    const lock = (where: ReturnType<typeof eq>) => tx.select().from(comments).where(where).orderBy(comments.id).for("update");
    const [first] = await lock(eq(comments.id, found.parentId ?? commentId));
    const replies = await lock(found.parentId === null ? eq(comments.parentId, commentId) : eq(comments.id, commentId));
    const note = found.parentId === null ? first : replies[0];
    if (!first || !note || note.deletedAt !== null) throw commentNotFound();

    const named = new Set(input.replyIds);
    const chosen = replies.filter((row) => named.has(row.id) && row.deletedAt === null);
    if (chosen.length !== named.size) throw commentNotFound();
    if (audience === "client" && note !== first && first.audience !== "client") {
      throw new ApiHttpError(409, "THREAD_INTERNAL", "Share the first note of this thread before its reply.");
    }
    if (audience === "client" && first.aboutCommentId !== null) {
      throw new ApiHttpError(409, "TEAM_THREAD", "A team thread about a client's note stays with the team.");
    }
    const going = note !== first ? [note] : [note, ...(audience === "client" ? chosen : replies)];
    const changed = going.filter((row) => row.audience !== audience);
    if (changed.length === 0) return;
    const ids = changed.map((row) => row.id);
    if (audience === "internal" && (versionId === null || (await seenOutside(tx, versionId, ids)))) {
      throw new ApiHttpError(
        409,
        "COMMENT_SEEN",
        versionId === null ? "A client or guest may have read this note." : "A client or guest has opened this version since the note was written.",
      );
    }

    const subject = versionId !== null ? { kind: "version" as const, id: versionId } : { kind: "script_version" as const, id: scriptVersionId! };
    await mentionsForAudience(tx, { by: input.by, subject, audience, commentIds: ids });
    await tx.update(comments).set({ audience, updatedAt: new Date() }).where(inArray(comments.id, ids));
    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: tx.workspaceId,
      actorUserId: audit.actorUserId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
      action: "comment.audience_changed",
      targetType: "comment",
      targetId: commentId,
      metadata: { ...(versionId !== null ? { versionId } : { scriptVersionId }), to: audience, commentIds: ids },
    });
  });
}

/** Whether someone outside wrote one of these, or opened the version after one was written. */
async function seenOutside(tx: ScopedRepository, versionId: string, commentIds: readonly string[]): Promise<boolean> {
  const [seen] = await tx
    .select({ id: comments.id })
    .from(comments)
    .innerJoin(versions, eq(versions.id, comments.versionId))
    .leftJoin(workspaceMembers, eq(workspaceMembers.userId, comments.authorUserId))
    .where(
      and(
        eq(comments.versionId, versionId),
        inArray(comments.id, [...commentIds]),
        or(
          isNotNull(comments.guestIdentityId),
          eq(workspaceMembers.role, "client_reviewer"),
          commentAuthorLeftOutside(),
          versionOpenedSinceComment(),
        ),
      ),
    )
    .limit(1);
  return seen !== undefined;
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
      .returning({ versionId: comments.versionId, taskId: comments.taskId, scriptId: comments.scriptId });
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
      metadata: changed.versionId !== null ? { versionId: changed.versionId } : changed.taskId !== null ? { taskId: changed.taskId } : { scriptId: changed.scriptId },
    });
  });
}
