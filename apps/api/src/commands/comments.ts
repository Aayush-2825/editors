/**
 * F4 comment/annotate. The audience is decided here and nowhere else (D9):
 * staff top level is internal unless a PM or owner picks otherwise, clients and
 * guests write to the client audience, and replies inherit their parent's.
 * Replies are one level deep. A comment is about a subject: a version of a video or of a script;
 * or a task (0024) or the live draft of a script (0027), whose comments are the team's own and
 * always internal.
 * A comment on a published version keeps the company its project is of (0032): outside the team
 * only that company reads it, and after a move nobody adds to its client thread.
 */
import {
  and,
  auditLogs,
  commentMentions,
  comments,
  canvases,
  canvasItems,
  canvasPublicationItems,
  canvasPublications,
  deliverables,
  eq,
  projects,
  generateId,
  inArray,
  isNotNull,
  isNull,
  or,
  publishedScriptVersion,
  scripts,
  scriptVersions,
  storyboardFrames,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  tasks,
  versionOpenedNow,
  versionOpenedSinceComment,
  commentAuthorLeftOutside,
  versionOpeningDue,
  versions,
  videoAnnotations,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { companyReads, deny, linkPermits, type MentionAuthor, type MentionSubject } from "@repo/authz";
import { appendEvent } from "@repo/commands";
import type { CommentAudience, DrawingShape } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { canvasGone, cardGone, publicationGone } from "./canvas.js";
import type { CanvasPinInput } from "@repo/shared";
import { lockGuestSession } from "./guests.js";
import { mentionable, mentionDoc, mentionsForAudience } from "./mentions.js";
import { versionGone as videoGone } from "./deliverables.js";
import { scriptArchived, versionGone } from "./scripts.js";
import { frameGone, storyboardGone, storyboardVersionGone } from "./storyboards.js";
import type { AuditSource } from "./support.js";

export type CommentAuthor =
  | { kind: "staff"; userId: string; mayChooseAudience: boolean }
  | { kind: "client"; userId: string }
  | { kind: "guest"; shareLinkId: string; sessionId: string; email: string; name: string };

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
  /** What a team member drew on the frame. It is read by whoever reads the comment. */
  readonly drawing?: { readonly elements: DrawingShape[]; readonly aspectRatio: string; readonly timestampMs: number };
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

/** On the live draft of a board: the team's own. `frameId` is the frame it stands beside. */
export interface StoryboardComment extends CommentText {
  readonly subject: { readonly kind: "storyboard"; readonly id: string; readonly frameId: string | null };
  readonly author: Extract<CommentAuthor, { kind: "staff" }>;
}

/** On a published version of a board, beside one of the frames it holds or none. */
export interface StoryboardVersionComment extends CommentText {
  readonly subject: { readonly kind: "storyboard_version"; readonly id: string; readonly storyboardId: string; readonly frameId: string | null };
  readonly author: CommentAuthor;
  readonly requestedAudience?: CommentAudience;
}

/** On the live canvas of a project: the team's own, beside a card or anywhere on the board. */
export interface CanvasComment extends CommentText {
  readonly subject: { readonly kind: "canvas"; readonly id: string; readonly itemId: string | null; readonly pin: CanvasPinInput | null };
  readonly author: Extract<CommentAuthor, { kind: "staff" }>;
}

/** On a publication of one, beside the card of that ordinal or none. */
export interface CanvasPublicationComment extends CommentText {
  readonly subject: { readonly kind: "canvas_publication"; readonly id: string; readonly canvasId: string; readonly ordinal: number | null; readonly pin: CanvasPinInput | null };
  readonly author: CommentAuthor;
  readonly requestedAudience?: CommentAudience;
}

export type CreateCommentInput = CanvasComment | CanvasPublicationComment | VersionComment | TaskComment | ScriptComment | ScriptVersionComment | StoryboardComment | StoryboardVersionComment;
const SUBJECT_COLUMN = { version: comments.versionId, task: comments.taskId, script: comments.scriptId, script_version: comments.scriptVersionId, storyboard: comments.storyboardId, storyboard_version: comments.storyboardVersionId, canvas: comments.canvasId, canvas_publication: comments.canvasPublicationId };

/** Who reads a new thread on a version (D9). */
const audienceOf = ({ author, requestedAudience }: VersionComment | ScriptVersionComment | StoryboardVersionComment | CanvasPublicationComment): CommentAudience =>
  author.kind !== "staff" ? "client" : ((author.mayChooseAudience ? requestedAudience : undefined) ?? "internal");

/** What only a comment on a version has: a frame of a video, and an audience to choose. */
function placeOf(input: CreateCommentInput): { frame: number | null; audience: CommentAudience } {
  if (input.subject.kind === "script_version") return { frame: null, audience: audienceOf(input as ScriptVersionComment) };
  if (input.subject.kind === "storyboard_version") return { frame: null, audience: audienceOf(input as StoryboardVersionComment) };
  if (input.subject.kind === "canvas_publication") return { frame: null, audience: audienceOf(input as CanvasPublicationComment) };
  if (input.subject.kind !== "version") return { frame: null, audience: "internal" };
  const { subject, frame } = input as VersionComment;
  const last = subject.durationFrames;
  if (frame !== null && last !== undefined && last !== null && frame > last) {
    throw new ApiHttpError(422, "FRAME_OUT_OF_RANGE", `Frame ${frame} is past the end of the video.`);
  }
  return { frame, audience: audienceOf(input as VersionComment) };
}

/** A published version a note is on: the four subjects someone outside the team can read about. */
type Published =
  | { readonly kind: "version" | "script_version" | "storyboard_version" | "canvas_publication"; readonly id: string; readonly scriptId?: string | null; readonly storyboardId?: string | null; readonly canvasId?: string | null };

/**
 * The company of the project the version is in, with the project row held so that a move waits
 * for this to commit. Taken before any lock below the project (§6.6).
 */
async function holdCompany(tx: ScopedRepository, subject: Published): Promise<string | null> {
  const [place] =
    subject.kind === "version"
      ? await tx.select({ projectId: deliverables.projectId }).from(versions).innerJoin(deliverables, eq(deliverables.id, versions.deliverableId)).where(eq(versions.id, subject.id))
      : subject.kind === "script_version"
        ? await tx.select({ projectId: scripts.projectId }).from(scripts).where(eq(scripts.id, subject.scriptId!))
        : subject.kind === "storyboard_version"
          ? await tx.select({ projectId: storyboards.projectId }).from(storyboards).where(eq(storyboards.id, subject.storyboardId!))
          : await tx.select({ projectId: canvases.projectId }).from(canvases).where(eq(canvases.id, subject.canvasId!));
  if (!place?.projectId) return null;
  const [project] = await tx.select({ clientId: projects.clientId }).from(projects).where(eq(projects.id, place.projectId)).for("share");
  return project?.clientId ?? null;
}

const isPublished = (subject: CreateCommentInput["subject"]): subject is Extract<CreateCommentInput["subject"], Published> =>
  subject.kind === "version" || subject.kind === "script_version" || subject.kind === "storyboard_version" || subject.kind === "canvas_publication";

/** What a client whose company the project left a moment ago is told: what the route answers next time. */
const subjectGone = { version: videoGone, script_version: versionGone, storyboard_version: storyboardVersionGone, canvas_publication: publicationGone };

const companyChanged = () =>
  new ApiHttpError(409, "COMMENT_COMPANY_CHANGED", "This note was written for a company the project is no longer of. It takes no reply the client would read.");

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
 * Holds the board, so that a version is neither hidden nor a frame removed before the note
 * commits, and looks again at what it is by now.
 */
async function holdStoryboard(tx: ScopedRepository, { subject, author }: StoryboardComment | StoryboardVersionComment): Promise<void> {
  const storyboardId = subject.kind === "storyboard" ? subject.id : subject.storyboardId;
  const [board] = await tx.select({ archivedAt: storyboards.archivedAt }).from(storyboards).where(and(eq(storyboards.id, storyboardId), isNull(storyboards.deletedAt))).for("share");
  if (!board) throw storyboardGone();
  if (subject.kind === "storyboard_version") {
    const [version] = await tx
      .select({ isClientVisible: storyboardVersions.isClientVisible })
      .from(storyboardVersions)
      .where(and(eq(storyboardVersions.id, subject.id), eq(storyboardVersions.storyboardId, storyboardId)));
    if (!version) throw storyboardVersionGone();
    if (author.kind !== "staff" && (board.archivedAt !== null || !version.isClientVisible)) throw storyboardVersionGone();
  }
  if (!subject.frameId) return;
  const [frame] =
    subject.kind === "storyboard"
      ? await tx.select({ id: storyboardFrames.id }).from(storyboardFrames).where(and(eq(storyboardFrames.id, subject.frameId), eq(storyboardFrames.storyboardId, storyboardId), isNull(storyboardFrames.deletedAt)))
      : await tx.select({ id: storyboardVersionFrames.frameId }).from(storyboardVersionFrames).where(and(eq(storyboardVersionFrames.frameId, subject.frameId), eq(storyboardVersionFrames.storyboardVersionId, subject.id)));
  if (!frame) throw frameGone();
}

/**
 * Holds the canvas, so that the card stays and the publication stays the current one until the
 * note commits, and looks again at what they are by now.
 */
async function holdCanvas(tx: ScopedRepository, { subject, author }: CanvasComment | CanvasPublicationComment): Promise<void> {
  const canvasId = subject.kind === "canvas" ? subject.id : subject.canvasId;
  const [canvas] = await tx.select({ current: canvases.currentPublicationId }).from(canvases).where(eq(canvases.id, canvasId)).for("share");
  if (!canvas) throw canvasGone();
  if (subject.kind === "canvas") {
    if (!subject.itemId) return;
    const [item] = await tx.select({ id: canvasItems.id }).from(canvasItems).where(and(eq(canvasItems.id, subject.itemId), eq(canvasItems.canvasId, canvasId))).for("key share");
    if (!item) throw cardGone();
    return;
  }
  const [publication] = await tx.select({ withdrawnAt: canvasPublications.withdrawnAt }).from(canvasPublications).where(and(eq(canvasPublications.id, subject.id), eq(canvasPublications.canvasId, canvasId)));
  if (!publication || (author.kind !== "staff" && (publication.withdrawnAt !== null || canvas.current !== subject.id))) throw publicationGone();
  if (subject.ordinal === null) return;
  const [card] = await tx.select({ ordinal: canvasPublicationItems.ordinal }).from(canvasPublicationItems).where(and(eq(canvasPublicationItems.publicationId, subject.id), eq(canvasPublicationItems.ordinal, subject.ordinal)));
  if (!card) throw cardGone();
}

/**
 * The note a team thread is about, held for update: the client reads it, and no thread
 * is about it yet. Two who ask at once queue here, and the second finds the first's.
 */
async function holdClientNote(tx: ScopedRepository, subject: CreateCommentInput["subject"], noteId: string) {
  if (subject.kind === "version") await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, subject.id)).for("share");
  const [note] = await tx
    .select({ audience: comments.audience, frame: comments.frame, scriptBlockId: comments.scriptBlockId, clientId: comments.clientId })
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

/** Nobody outside the team draws (OV-API-SPEC §5); a request of theirs carrying a drawing is refused whole. */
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
    // Locks (MASTER §5): project → share link → guest session → script, version or task → the
    // parent, whose audience a manager may be changing.
    let inherited: CommentAudience | undefined;
    const company = isPublished(subject) ? await holdCompany(tx, subject) : null;
    // The route let the guest in before this: the link may be revoked or closed to notes by now.
    const guest = author.kind === "guest" ? await lockGuestSession(tx, author, "share") : null;
    if (guest && !linkPermits(guest.link, "comment")) throw new AuthzDeniedError(deny("link_permission"));
    // Whose notes this author reads and writes among: a client's their company's, a guest's the project's.
    let reader = company;
    if (author.kind === "client") {
      const [member] = await tx.select({ clientId: workspaceMembers.clientId }).from(workspaceMembers).where(eq(workspaceMembers.userId, author.userId));
      reader = member?.clientId ?? null;
      // The project moved between the route's decision and the lock.
      if (company !== null && company !== reader && isPublished(subject)) throw subjectGone[subject.kind]();
    }
    let threadCompany: string | null = null;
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
    if (subject.kind === "storyboard" || subject.kind === "storyboard_version") await holdStoryboard(tx, input as StoryboardComment | StoryboardVersionComment);
    if (subject.kind === "canvas" || subject.kind === "canvas_publication") await holdCanvas(tx, input as CanvasComment | CanvasPublicationComment);
    const drawing = subject.kind === "version" ? (input as VersionComment).drawing : undefined;
    // The drawing names the version too: held here, in the order of the other locks.
    if (drawing && !named) await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, subject.id)).for("key share");
    // As an audience change locks them: the version, then the note.
    const note = about === undefined ? undefined : await holdClientNote(tx, subject, about);
    if (input.parentId) {
      // Named people already hold the version.
      if (subject.kind === "version" && !named) await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, subject.id)).for("key share");
      const [parent] = await tx
        .select({ audience: comments.audience, parentId: comments.parentId, clientId: comments.clientId })
        .from(comments)
        .where(
          and(
            eq(comments.id, input.parentId),
            eq(SUBJECT_COLUMN[subject.kind], subject.id),
            // A note on a version names its board too: a draft's thread is the draft's alone.
            subject.kind === "storyboard" ? isNull(comments.storyboardVersionId) : undefined,
            subject.kind === "canvas" ? isNull(comments.canvasPublicationId) : undefined,
            isNull(comments.deletedAt),
          ),
        )
        .limit(1)
        .for("share");
      // Clients and guests cannot see internal comments, so cannot reply to one.
      if (!parent || (author.kind !== "staff" && (parent.audience !== "client" || !companyReads(parent.clientId, reader)))) {
        throw new ApiHttpError(404, "COMMENT_NOT_FOUND", "Parent comment not found.");
      }
      if (parent.parentId) {
        throw new ApiHttpError(422, "REPLY_DEPTH", "Reply to the first comment of the thread.");
      }
      if (parent.audience === "client" && parent.clientId !== null && parent.clientId !== company) throw companyChanged();
      inherited = parent.audience;
      threadCompany = parent.clientId;
    }

    const audience = note ? "internal" : (inherited ?? place.audience);
    // Boards and canvases take no mentions: their request schemas refuse the field.
    const people = named ? await mentionable(tx, { by: named.by, subject: subject as MentionSubject, audience, ids: named.ids }) : [];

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
        storyboardId: subject.kind === "storyboard" ? subject.id : subject.kind === "storyboard_version" ? subject.storyboardId : null,
        storyboardVersionId: subject.kind === "storyboard_version" ? subject.id : null,
        storyboardFrameId: subject.kind === "storyboard" || subject.kind === "storyboard_version" ? subject.frameId : null,
        canvasId: subject.kind === "canvas" ? subject.id : subject.kind === "canvas_publication" ? subject.canvasId : null,
        canvasPublicationId: subject.kind === "canvas_publication" ? subject.id : null,
        canvasItemId: subject.kind === "canvas" ? subject.itemId : null,
        canvasOrdinal: subject.kind === "canvas_publication" ? subject.ordinal : null,
        pinX: subject.kind === "canvas" || subject.kind === "canvas_publication" ? (subject.pin?.x ?? null) : null,
        pinY: subject.kind === "canvas" || subject.kind === "canvas_publication" ? (subject.pin?.y ?? null) : null,
        pinSpace: subject.kind === "canvas" || subject.kind === "canvas_publication" ? (subject.pin?.space ?? null) : null,
        aboutCommentId: about ?? null,
        parentId: input.parentId ?? null,
        authorUserId,
        guestIdentityId: guest?.identity.id ?? null,
        guestName: author.kind === "guest" ? author.name : null,
        frame: note ? note.frame : place.frame,
        body: people.length > 0 ? mentionDoc(input.body, people) : toRichText(input.body),
        plainText: input.body,
        audience,
        // A reply stays with its thread's company, and a team thread with its note's.
        clientId: isPublished(subject) ? (note?.clientId ?? threadCompany ?? reader) : null,
      })
      .returning();

    if (people.length > 0) await tx.insert(commentMentions).values(people.map(({ userId }) => ({ workspaceId: tx.workspaceId, commentId: comment!.id, userId })));
    const [annotation] = drawing
      ? await tx
          .insert(videoAnnotations)
          .values({ id: generateId(), workspaceId: tx.workspaceId, versionId: subject.id, commentId: comment!.id, authorUserId, frameNumber: comment!.frame!, ...drawing })
          .returning()
      : [];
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
    return { comment: comment!, mentions: people, annotation: annotation ?? null };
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
    const [found] = await tx.select({ versionId: comments.versionId, scriptId: comments.scriptId, scriptVersionId: comments.scriptVersionId, storyboardId: comments.storyboardId, storyboardVersionId: comments.storyboardVersionId, canvasId: comments.canvasId, canvasPublicationId: comments.canvasPublicationId, parentId: comments.parentId }).from(comments).where(eq(comments.id, commentId)).limit(1);
    if (!found || (found.versionId === null && found.scriptVersionId === null && found.storyboardVersionId === null && found.canvasPublicationId === null)) throw commentNotFound();
    const { versionId, scriptVersionId, storyboardVersionId, canvasPublicationId } = found;
    const company = await holdCompany(
      tx,
      versionId !== null
        ? { kind: "version", id: versionId }
        : scriptVersionId !== null
          ? { kind: "script_version", id: scriptVersionId, scriptId: found.scriptId }
          : storyboardVersionId !== null
            ? { kind: "storyboard_version", id: storyboardVersionId, storyboardId: found.storyboardId }
            : { kind: "canvas_publication", id: canvasPublicationId!, canvasId: found.canvasId },
    );
    if (versionId !== null) await tx.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).for("share");
    else if (scriptVersionId !== null) await tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.id, found.scriptId!)).for("share");
    else if (storyboardVersionId !== null) await tx.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.id, found.storyboardId!)).for("share");
    else await tx.select({ id: canvases.id }).from(canvases).where(eq(canvases.id, found.canvasId!)).for("share");
    const lock = (where: ReturnType<typeof eq>) => tx.select().from(comments).where(where).orderBy(comments.id).for("update");
    const [first] = await lock(eq(comments.id, found.parentId ?? commentId));
    const replies = await lock(found.parentId === null ? eq(comments.parentId, commentId) : eq(comments.id, commentId));
    const note = found.parentId === null ? first : replies[0];
    if (!first || !note || note.deletedAt !== null) throw commentNotFound();
    if (first.clientId !== null && first.clientId !== company) throw companyChanged();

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

    // Boards and canvases take no mentions.
    const subject = versionId !== null ? { kind: "version" as const, id: versionId } : scriptVersionId !== null ? { kind: "script_version" as const, id: scriptVersionId } : null;
    if (subject) await mentionsForAudience(tx, { by: input.by, subject, audience, commentIds: ids });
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
      metadata: { ...(versionId !== null ? { versionId } : scriptVersionId !== null ? { scriptVersionId } : storyboardVersionId !== null ? { storyboardVersionId } : { canvasPublicationId }), to: audience, commentIds: ids },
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
      .returning({ versionId: comments.versionId, taskId: comments.taskId, scriptId: comments.scriptId, storyboardId: comments.storyboardId, canvasId: comments.canvasId });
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
      metadata: changed.versionId !== null ? { versionId: changed.versionId } : changed.taskId !== null ? { taskId: changed.taskId } : changed.scriptId !== null ? { scriptId: changed.scriptId } : changed.storyboardId !== null ? { storyboardId: changed.storyboardId } : { canvasId: changed.canvasId },
    });
  });
}
