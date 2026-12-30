/**
 * Who an event notifies and with what (ARCHITECTURE §5 of the A8 plan, F10).
 * One function serves the Inbox and the email consumer, so the two cannot
 * disagree about recipients.
 *
 * Every recipient's access is re-checked here, when the consumer runs, not
 * when the event was written: a seat holder who lost access in between gets
 * nothing (`loadPolicyContext` + `authorize(view)`). The text is written for
 * the recipient's audience: a client never sees internal review states, and
 * people appear as a name only (D1).
 */
import { anonymousGuest, authorize, loadActor, loadPolicyContext, shownName, type ResourceRef } from "@repo/authz";
import {
  and,
  channelMembers,
  canvases,
  canvasPublications,
  channels,
  chatChannelReaders,
  clientProjectAccess,
  commentMentions,
  comments,
  deliverables,
  desc,
  eq,
  inArray,
  invoiceLocksAt,
  isNotNull,
  isNull,
  messages,
  or,
  projectFiles,
  projectMemberAssignments,
  guestIdentities,
  projects,
  rawAssignments,
  rawFolders,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  scripts,
  scriptVersions,
  storyboardVersions,
  shareLinks,
  tasks,
  users,
  versions,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
  inLiveProject
} from "@repo/db";
import { GRACE_PERIOD_DAYS, isWorkspaceWritable, type InboxTargetType, type NotificationType } from "@repo/shared";
import type { EventPayload, EventType } from "../catalogue.js";
import { isEvent, type ConsumerEvent } from "./envelope.js";

export type Audience = "staff" | "client";

export interface Delivery {
  readonly userId: string;
  readonly type: NotificationType;
  /** Also sent by email (subject to preferences). */
  readonly email: boolean;
  /** Null for an item about the workspace itself. */
  readonly projectId: string | null;
  /** Null for an item about a project rather than a version. */
  readonly versionId: string | null;
  readonly targetType: InboxTargetType;
  readonly targetId: string;
  readonly groupKey: string;
  readonly text: (audience: Audience) => { title: string; body: string };
}

/** A delivery after the access check, with its text and link written for the recipient. */
export interface ResolvedDelivery extends Delivery {
  readonly audience: Audience;
  readonly title: string;
  readonly body: string;
  readonly linkUrl: string;
}

/** The start of what was written, as a notification shows it. */
const excerpt = (text: string) => text.slice(0, 140);

/**
 * The conversation an event belongs to, null when it is none. Its items fold
 * together, and it mails a person once in ten minutes (`email.ts`).
 */
export function conversationOf(event: { readonly type: string; readonly payload: Record<string, unknown> }): string | null {
  if (event.type === ("comment.created" satisfies EventType)) return `comments:${String(event.payload.versionId)}`;
  if (event.type === ("canvas.published" satisfies EventType)) return `canvas:${String(event.payload.projectId)}`;
  if (event.type === ("chat.message_created" satisfies EventType)) return `chat:${String(event.payload.channelId)}`;
  return null;
}

interface Place {
  /** Null for a script outside any project, which is opened by its own address. */
  readonly projectId: string | null;
  readonly versionId: string | null;
  /** A script's version; `versionId` is a video's. */
  readonly script?: { readonly id: string; readonly versionId: string };
  readonly storyboard?: { readonly id: string; readonly versionId: string };
  /** A script's live draft, which only the team reads. */
  readonly draftOf?: string;
  /** What is published of the project's canvas, which only a client is sent to. */
  readonly canvas?: boolean;
}

/** A version's page; without a version, the project's (only staff hear of those). */
const linkFor = (audience: Audience, { projectId, versionId, script, storyboard, draftOf, canvas }: Place) => {
  if (canvas) return `/portal/projects/${encodeURIComponent(projectId!)}/canvas`;
  if (draftOf) return `/scripts/${encodeURIComponent(draftOf)}`;
  if (storyboard) {
    const version = encodeURIComponent(storyboard.versionId);
    return audience === "client" ? `/portal/storyboards/${version}` : `/storyboards/${encodeURIComponent(storyboard.id)}?version=${version}`;
  }
  if (script) {
    const version = encodeURIComponent(script.versionId);
    return audience === "client" ? `/portal/scripts/${version}` : `/scripts/${encodeURIComponent(script.id)}?version=${version}`;
  }
  if (versionId === null) return `/projects/${encodeURIComponent(projectId!)}`;
  return audience === "client"
    ? `/portal/videos/${encodeURIComponent(versionId)}`
    : `/projects/${encodeURIComponent(projectId!)}/videos/${encodeURIComponent(versionId)}`;
};

interface ReviewFacts {
  readonly name: string;
  readonly versionNumber: number;
  /** Who uploaded or published the version. */
  readonly uploadedBy: string | null;
  readonly assigneeId: string | null;
  readonly requestedBy: string | null;
  readonly stage: "internal" | "client";
}

type ReviewRef = { requestId?: string; versionId: string; taskId: string | null } | { requestId: string; scriptVersionId: string; taskId: null } | { requestId: string; storyboardVersionId: string; taskId: null };

async function loadFacts(repo: ScopedRepository, ref: ReviewRef): Promise<ReviewFacts | null> {
  const [row] =
    "storyboardVersionId" in ref
      ? await repo
          .select({ name: storyboardVersions.title, versionNumber: storyboardVersions.versionNumber, uploadedBy: storyboardVersions.publishedById })
          .from(storyboardVersions)
          .where(eq(storyboardVersions.id, ref.storyboardVersionId))
          .limit(1)
      : "scriptVersionId" in ref
      ? await repo
          // What it was published as: a client reads this.
          .select({ name: scriptVersions.title, versionNumber: scriptVersions.versionNumber, uploadedBy: scriptVersions.createdByUserId })
          .from(scriptVersions)
          .where(eq(scriptVersions.id, ref.scriptVersionId))
          .limit(1)
      : await repo
          .select({ name: deliverables.name, versionNumber: versions.versionNumber, uploadedBy: versions.uploadedBy })
          .from(versions)
          .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
          .where(eq(versions.id, ref.versionId))
          .limit(1);
  if (!row) return null;
  let assigneeId: string | null = null;
  if (ref.taskId) {
    const [task] = await repo.select({ assigneeId: tasks.assigneeId }).from(tasks).where(eq(tasks.id, ref.taskId)).limit(1);
    assigneeId = task?.assigneeId ?? null;
  }
  let requestedBy: string | null = null;
  let stage: "internal" | "client" = "internal";
  if (ref.requestId) {
    const [request] = await repo
      .select({ requestedBy: reviewRequests.requestedBy, stage: reviewRequests.stage })
      .from(reviewRequests)
      .where(eq(reviewRequests.id, ref.requestId))
      .limit(1);
    requestedBy = request?.requestedBy ?? null;
    if (request?.stage === "client") stage = "client";
  }
  return {
    name: row.name,
    versionNumber: row.versionNumber,
    uploadedBy: row.uploadedBy,
    assigneeId,
    requestedBy,
    stage,
  };
}

async function userName(repo: ScopedRepository, userId: string | null): Promise<string> {
  if (!userId) return "Someone";
  const [row] = await repo
    .select({ name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.userId, userId))
    .limit(1);
  // An account may be named by its address, and what carries this name reaches clients.
  return row ? shownName(row.name) : "Someone";
}

/** The name a guest gave when they decided, which only staff read. */
async function guestName(repo: ScopedRepository, decisionId: string): Promise<string> {
  const [row] = await repo.select({ name: reviewDecisions.guestName }).from(reviewDecisions).where(eq(reviewDecisions.id, decisionId)).limit(1);
  return row?.name ?? "A guest";
}

/** Every owner, and the project managers assigned to the project. */
async function ownersAndPms(repo: ScopedRepository, projectId: string): Promise<string[]> {
  const rows = await repo
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .leftJoin(
      projectMemberAssignments,
      and(eq(projectMemberAssignments.memberId, workspaceMembers.id), eq(projectMemberAssignments.projectId, projectId)),
    )
    .where(
      or(
        eq(workspaceMembers.role, "agency_owner"),
        and(eq(workspaceMembers.role, "project_manager"), isNotNull(projectMemberAssignments.id)),
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * "The PM" of a PM item (A8 plan Q4): the requester if they are an owner or PM;
 * otherwise the project managers assigned to the project; otherwise every owner.
 */
export async function pmRecipients(
  repo: ScopedRepository,
  input: { projectId: string; requestedBy: string | null },
): Promise<string[]> {
  const managers = await repo
    .select({ id: workspaceMembers.id, userId: workspaceMembers.userId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.role, ["agency_owner", "project_manager"]));
  if (input.requestedBy && managers.some((m) => m.userId === input.requestedBy)) return [input.requestedBy];
  const assigned = await repo
    .select({ memberId: projectMemberAssignments.memberId })
    .from(projectMemberAssignments)
    .where(eq(projectMemberAssignments.projectId, input.projectId));
  const assignedIds = new Set(assigned.map((a) => a.memberId));
  const assignedPms = managers.filter((m) => m.role === "project_manager" && assignedIds.has(m.id));
  if (assignedPms.length > 0) return assignedPms.map((m) => m.userId);
  return managers.filter((m) => m.role === "agency_owner").map((m) => m.userId);
}

async function seatUsers(repo: ScopedRepository, requestId: string, filter: { seatIds?: readonly string[]; pending?: boolean }) {
  const rows = await repo
    .select({ id: reviewRequestReviewers.id, userId: reviewRequestReviewers.userId, state: reviewRequestReviewers.state })
    .from(reviewRequestReviewers)
    .where(eq(reviewRequestReviewers.requestId, requestId));
  return rows.filter(
    (seat) =>
      seat.userId !== null &&
      (!filter.seatIds || filter.seatIds.includes(seat.id)) &&
      (!filter.pending || seat.state === "pending"),
  ) as { id: string; userId: string; state: string }[];
}

const unique = <T>(values: readonly (T | null | undefined)[]): T[] => [...new Set(values.filter((v): v is T => v != null))];

type Intent = Pick<Delivery, "userId" | "type" | "email" | "text"> & {
  /** Someone has to act on it, so it also goes to the person whose act raised it. */
  readonly alsoToActor?: boolean;
};

const finalFiles = (name: string) => ({ title: `Final files ready: ${name}`, body: `The final files of ${name} are ready.` });

/** The version that was handed over, while it still is: reopening takes it back. */
async function deliveredVersion(repo: ScopedRepository, deliverableId: string): Promise<string | null> {
  const [row] = await repo
    .select({ versionId: deliverables.currentVersionId })
    .from(deliverables)
    .where(and(eq(deliverables.id, deliverableId), isNotNull(deliverables.deliveredAt)))
    .limit(1);
  return row?.versionId ?? null;
}

interface Plan {
  readonly list: Intent[];
  /** What a recipient must still be able to see. */
  readonly resource: ResourceRef;
  /** With a version the link is to it; without one, to the project. */
  readonly refs: Pick<Delivery, "targetType" | "targetId" | "groupKey"> & Place;
}

const counted = (count: number, thing: string) => (count === 0 ? [] : [`${count} ${thing}${count === 1 ? "" : "s"}`]);

/** A task that is still theirs. */
async function taskAssigned(repo: ScopedRepository, { payload, actor }: ConsumerEvent<"task.assigned">): Promise<Plan | null> {
  const { taskId, projectId, assigneeId } = payload;
  const [task] = await repo
    .select({ title: tasks.title, description: tasks.description })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.assigneeId, assigneeId)))
    .limit(1);
  if (!task) return null;
  const title = `${await userName(repo, actor?.id ?? null)} assigned you "${task.title}"`;
  const body = excerpt(task.description || "A new task is waiting for you.");
  return {
    resource: { kind: "task", id: taskId },
    refs: { projectId, versionId: null, targetType: "task", targetId: taskId, groupKey: `task:${taskId}` },
    list: [{ userId: assigneeId, type: "task_assigned", email: true, text: () => ({ title, body }) }],
  };
}

/**
 * "Tell the client" (CANVAS-MODE-PLAN §11): the contacts of the project, while that publication
 * is still the one shown. The words name the project and nothing on the canvas, so a card
 * hidden since is not given away. `delivered` is the type: something was handed to them.
 */
async function canvasPublished(repo: ScopedRepository, { payload }: ConsumerEvent<"canvas.published">): Promise<Plan | null> {
  const { projectId, publicationId, tellClient } = payload;
  if (!tellClient) return null;
  const [shown] = await repo
    .select({ name: projects.name })
    .from(canvases)
    .innerJoin(canvasPublications, eq(canvasPublications.id, canvases.currentPublicationId))
    .innerJoin(projects, eq(projects.id, canvases.projectId))
    .where(and(eq(canvases.projectId, projectId), eq(canvasPublications.id, publicationId), isNull(canvasPublications.withdrawnAt)))
    .limit(1);
  if (!shown) return null;
  const contacts = await repo
    .select({ userId: workspaceMembers.userId })
    .from(clientProjectAccess)
    .innerJoin(workspaceMembers, eq(workspaceMembers.id, clientProjectAccess.memberId))
    .where(eq(clientProjectAccess.projectId, projectId));
  const text = { title: `New on the canvas of ${shown.name}`, body: "The team has published it for you to look at." };
  return {
    resource: { kind: "canvas_publication", id: publicationId },
    refs: { projectId, versionId: null, targetType: "project", targetId: projectId, groupKey: `canvas:${projectId}`, canvas: true },
    list: contacts.map(({ userId }) => ({ userId, type: "delivered", email: true, text: () => text })),
  };
}

/** The version's uploader and whoever made the video hear what is said about it. */
async function commentCreated(repo: ScopedRepository, event: ConsumerEvent<"comment.created">): Promise<Plan | null> {
  const { commentId, versionId, projectId } = event.payload;
  const [row] = await repo
    .select({ text: comments.plainText, authorId: comments.authorUserId, name: deliverables.name, uploadedBy: versions.uploadedBy, createdById: deliverables.createdById })
    .from(comments)
    .innerJoin(versions, eq(versions.id, comments.versionId))
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .where(and(eq(comments.id, commentId), isNull(comments.deletedAt)))
    .limit(1);
  if (!row) return null;
  const text = { title: `${await userName(repo, row.authorId)} commented on ${row.name}`, body: excerpt(row.text) };
  return {
    resource: { kind: "comment", id: commentId },
    refs: { projectId, versionId, targetType: "comment", targetId: commentId, groupKey: conversationOf(event)! },
    // Whoever the comment names gets the mention, and is left out of this.
    list: unique([row.uploadedBy, row.createdById])
      .filter((userId) => !event.payload.mentionedUserIds?.includes(userId))
      .map((userId) => ({ userId, type: "video_comment", email: true, text: () => text })),
  };
}

/**
 * The people a comment names, while it still names them: an audience change takes a
 * client's mention away. Whether each may still read the comment is asked with the rest.
 */
async function commentMentioned(repo: ScopedRepository, { payload }: ConsumerEvent<"comment.mentioned">): Promise<Plan | null> {
  const { commentId, mentionedUserIds } = payload;
  const [row] = await repo
    .select({ text: comments.plainText, authorId: comments.authorUserId, versionId: comments.versionId, taskId: comments.taskId, scriptId: comments.scriptId, scriptVersionId: comments.scriptVersionId })
    .from(comments)
    .where(and(eq(comments.id, commentId), isNull(comments.deletedAt)))
    .limit(1);
  if (!row) return null;
  const about = await subjectOf(repo, row);
  if (!about) return null;
  const named = await repo
    .select({ userId: commentMentions.userId })
    .from(commentMentions)
    .where(and(eq(commentMentions.commentId, commentId), inArray(commentMentions.userId, [...mentionedUserIds])));
  const text = { title: `${await userName(repo, row.authorId)} mentioned you on ${about.name}`, body: excerpt(row.text) };
  return {
    resource: { kind: "comment", id: commentId },
    // Its own group: a mention is not folded into the talk around it.
    refs: { ...about.place, targetType: "comment", targetId: commentId, groupKey: `mention:${commentId}` },
    list: named.map(({ userId }) => ({ userId, type: "mention", email: true, text: () => text })),
  };
}

/** What a comment is on: its name as its readers know it, and where it is opened. */
async function subjectOf(
  repo: ScopedRepository,
  row: { versionId: string | null; taskId: string | null; scriptId: string | null; scriptVersionId: string | null },
): Promise<{ name: string; place: Place } | null> {
  if (row.versionId) {
    const [video] = await repo
      .select({ name: deliverables.name, projectId: deliverables.projectId })
      .from(versions)
      .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
      .where(eq(versions.id, row.versionId))
      .limit(1);
    return video ? { name: video.name, place: { projectId: video.projectId, versionId: row.versionId } } : null;
  }
  if (row.taskId) {
    const [task] = await repo.select({ name: tasks.title, projectId: tasks.projectId }).from(tasks).where(eq(tasks.id, row.taskId)).limit(1);
    return task ? { name: task.name, place: { projectId: task.projectId, versionId: null } } : null;
  }
  const [script] = await repo.select({ name: scripts.title, projectId: scripts.projectId }).from(scripts).where(eq(scripts.id, row.scriptId!)).limit(1);
  if (!script) return null;
  const place = { projectId: script.projectId, versionId: null };
  if (!row.scriptVersionId) return { name: script.name, place: { ...place, draftOf: row.scriptId! } };
  // A version goes by what it was published as: a client reads this.
  const [version] = await repo.select({ name: scriptVersions.title }).from(scriptVersions).where(eq(scriptVersions.id, row.scriptVersionId)).limit(1);
  return version ? { name: version.name, place: { ...place, script: { id: row.scriptId!, versionId: row.scriptVersionId } } } : null;
}

/** Footage that is still theirs and still there. */
async function rawAssigned(repo: ScopedRepository, { payload, actor }: ConsumerEvent<"raw.assigned">): Promise<Plan | null> {
  const { projectId, memberId, folderIds, fileIds } = payload;
  const [to] = await repo
    .select({ userId: workspaceMembers.userId, project: projects.name })
    .from(workspaceMembers)
    .innerJoin(projects, eq(projects.id, projectId))
    .where(eq(workspaceMembers.id, memberId))
    .limit(1);
  if (!to) return null;
  const folders = await repo
    .select({ id: rawFolders.id })
    .from(rawAssignments)
    .innerJoin(rawFolders, and(eq(rawFolders.id, rawAssignments.rawFolderId), isNull(rawFolders.deletedAt)))
    .where(and(eq(rawAssignments.memberId, memberId), inArray(rawAssignments.rawFolderId, folderIds)));
  const files = await repo
    .select({ id: projectFiles.id })
    .from(rawAssignments)
    .innerJoin(projectFiles, and(eq(projectFiles.id, rawAssignments.projectFileId), isNull(projectFiles.deletedAt)))
    .where(and(eq(rawAssignments.memberId, memberId), inArray(rawAssignments.projectFileId, fileIds)));
  const what = [...counted(folders.length, "folder"), ...counted(files.length, "file")];
  if (what.length === 0) return null;
  const text = { title: `${await userName(repo, actor?.id ?? null)} assigned you footage in ${to.project}`, body: `${what.join(" and ")}.` };
  return {
    resource: { kind: "project", id: projectId },
    refs: { projectId, versionId: null, targetType: "project", targetId: projectId, groupKey: `raw:${projectId}` },
    list: [{ userId: to.userId, type: "raw_assigned", email: false, text: () => text }],
  };
}

/** The deliveries an event intends, before the access check and the actor exclusion. */
async function intents(repo: ScopedRepository, event: ConsumerEvent): Promise<Plan | null> {
  if (isEvent(event, "canvas.published")) return canvasPublished(repo, event);
  if (isEvent(event, "task.assigned")) return taskAssigned(repo, event);
  if (isEvent(event, "comment.created")) return commentCreated(repo, event);
  if (isEvent(event, "comment.mentioned")) return commentMentioned(repo, event);
  if (isEvent(event, "raw.assigned")) return rawAssigned(repo, event);
  if (isEvent(event, "version.ready") || isEvent(event, "version.failed")) {
    const p = event.payload;
    const facts = await loadFacts(repo, p);
    if (!facts) return null;
    const ready = event.type === "version.ready";
    return {
      resource: { kind: "version", id: p.versionId },
      refs: { projectId: p.projectId, versionId: p.versionId, targetType: "version", targetId: p.versionId, groupKey: `version:${p.versionId}` },
      list: [
        {
          userId: p.uploadedBy,
          type: ready ? "version_ready" : "version_failed",
          email: false,
          text: () =>
            ready
              ? { title: `Version ${p.versionNumber} is ready`, body: `${facts.name} finished processing and can be reviewed.` }
              : { title: `Version ${p.versionNumber} failed to process`, body: `${facts.name} could not be processed. Upload it again.` },
        },
      ],
    };
  }

  if (isEvent(event, "deliverable.delivered")) {
    const { projectId, deliverableId } = event.payload;
    const versionId = await deliveredVersion(repo, deliverableId);
    const facts = versionId && (await loadFacts(repo, { versionId, taskId: null }));
    if (!facts) return null;
    const contacts = await repo
      .select({ userId: workspaceMembers.userId })
      .from(clientProjectAccess)
      .innerJoin(workspaceMembers, eq(workspaceMembers.id, clientProjectAccess.memberId))
      .where(eq(clientProjectAccess.projectId, projectId));
    return {
      resource: { kind: "version", id: versionId },
      refs: { projectId, versionId, targetType: "version", targetId: versionId, groupKey: `version:${versionId}` },
      list: contacts.map(({ userId }) => ({ userId, type: "delivered", email: true, text: () => finalFiles(facts.name) })),
    };
  }

  if (
    !(
      isEvent(event, "review.requested") ||
      isEvent(event, "review.decided") ||
      isEvent(event, "review.completed") ||
      isEvent(event, "review.cancelled") ||
      isEvent(event, "review.superseded") ||
      isEvent(event, "review.reviewers_amended") ||
      isEvent(event, "review.no_eligible_reviewers")
    )
  ) {
    return null;
  }
  const p = event.payload as EventPayload<"review.requested"> & Record<string, unknown>;
  const { requestId, subject } = p;
  const facts = await loadFacts(
    repo,
    !subject
      ? { requestId, versionId: p.versionId!, taskId: p.taskId }
      : subject.kind === "script_version"
        ? { requestId, scriptVersionId: subject.versionId, taskId: null }
        : { requestId, storyboardVersionId: subject.versionId, taskId: null },
  );
  if (!facts) return null;
  const refs = {
    projectId: p.projectId,
    versionId: p.versionId,
    ...(subject ? { [subject.kind === "script_version" ? "script" : "storyboard"]: { id: subject.containerId, versionId: subject.versionId } } : {}),
    targetType: "review_request" as const,
    targetId: p.requestId,
    groupKey: `review:${p.requestId}`,
  };
  const resource: ResourceRef = { kind: "review_request", id: p.requestId };
  // A video goes by its name; anything else says what it is.
  const label = `${subject ? (subject.kind === "script_version" ? "the script " : "the storyboard ") : ""}${facts.name} v${facts.versionNumber}`;
  const Label = subject ? `T${label.slice(1)}` : label;
  const list: Intent[] = [];

  switch (event.type) {
    case "review.requested":
    case "review.reviewers_amended": {
      const requester = await userName(repo, facts.requestedBy);
      const seatIds = event.type === "review.requested" ? p.seatIds : (event.payload as EventPayload<"review.reviewers_amended">).addedSeatIds;
      for (const seat of await seatUsers(repo, p.requestId, { seatIds })) {
        list.push({
          userId: seat.userId,
          type: "review_requested",
          email: true,
          text: () => ({ title: `Review requested: ${facts.name}`, body: `${requester} asked you to review ${label}.` }),
        });
      }
      break;
    }
    case "review.decided": {
      const d = event.payload as EventPayload<"review.decided">;
      if (d.outcome !== "open") break; // a closing decision is announced by review.completed
      if (!facts.requestedBy) break;
      const seats = await repo
        .select({ state: reviewRequestReviewers.state })
        .from(reviewRequestReviewers)
        .where(eq(reviewRequestReviewers.requestId, p.requestId));
      const counted = seats.filter((s) => s.state !== "ineligible");
      const approved = counted.filter((s) => s.state === "approved").length;
      const decider = d.decidedBy.kind === "guest" ? await guestName(repo, d.decisionId) : await userName(repo, d.decidedBy.id);
      list.push({
        userId: facts.requestedBy,
        type: "review_decided",
        email: false,
        text: () => ({
          title: `${decider} ${d.decision === "approve" ? "approved" : "responded to"} ${facts.name}`,
          body: `${approved} of ${counted.length} approved ${label}.`,
        }),
      });
      break;
    }
    case "review.completed": {
      const c = event.payload as EventPayload<"review.completed">;
      const type: NotificationType = c.outcome === "approved" ? "review_decided" : "changes_requested";
      const text = () =>
        c.outcome === "approved"
          ? { title: `${facts.name} approved`, body: `${Label} was approved.` }
          : { title: `Changes requested on ${facts.name}`, body: `Changes were requested on ${label}.` };
      for (const userId of unique([facts.uploadedBy, facts.assigneeId, facts.requestedBy])) {
        list.push({ userId, type, email: true, text });
      }
      // Only a video waits to be sent on, and only a video pays.
      if (!subject && c.outcome === "approved" && c.stage === "internal" && !c.isFinal) {
        const requester = await pmRecipients(repo, { projectId: p.projectId, requestedBy: facts.requestedBy });
        for (const userId of unique([...requester, ...(await ownersAndPms(repo, p.projectId))])) {
          list.push({
            userId,
            type: "send_to_client_ready",
            email: false,
            alsoToActor: true,
            text: () => ({ title: `Ready to send to the client: ${facts.name}`, body: `${label} passed internal review.` }),
          });
        }
      }
      if (!subject && c.outcome === "approved" && c.isFinal && (c.earning?.status === "no_payee" || c.earning?.status === "no_rate")) {
        const reason = c.earning.status;
        for (const userId of await pmRecipients(repo, { projectId: p.projectId, requestedBy: facts.requestedBy })) {
          list.push({
            userId,
            type: "payable_editor_missing",
            email: false,
            text: () => ({
              title: `No earning accrued for ${facts.name}`,
              body:
                reason === "no_payee"
                  ? `${label} was approved but has no payable editor. Set one to accrue the earning.`
                  : `${label} was approved but its payee has no per-deliverable rate. Record the earning as an adjustment.`,
            }),
          });
        }
      }
      break;
    }
    case "review.cancelled":
    case "review.superseded": {
      const cancelled = event.type === "review.cancelled";
      for (const seat of await seatUsers(repo, p.requestId, { pending: true })) {
        list.push({
          userId: seat.userId,
          type: "review_closed",
          email: false,
          text: () => ({
            title: `Review closed: ${facts.name}`,
            body: cancelled ? `The review of ${label} was cancelled.` : `${Label} was replaced by a newer version.`,
          }),
        });
      }
      break;
    }
    case "review.no_eligible_reviewers": {
      for (const userId of await pmRecipients(repo, { projectId: p.projectId, requestedBy: facts.requestedBy })) {
        list.push({
          userId,
          type: "no_eligible_reviewers",
          email: false,
          text: () => ({ title: `No reviewers left on ${facts.name}`, body: `Nobody who can decide ${label} is left. Add a reviewer or cancel the request.` }),
        });
      }
      break;
    }
  }
  return { list, resource, refs };
}

type AccessEvent = ConsumerEvent<"project.access_requested"> | ConsumerEvent<"project.access_decided">;

/**
 * Project access (B2c). The request goes to the project's PMs, else the owners.
 * The answer goes back to the editor, who after a refusal may not see the
 * project, so that one is checked by role alone and names nothing.
 */
async function accessDeliveries(repo: ScopedRepository, event: AccessEvent): Promise<ResolvedDelivery[]> {
  const { requestId, projectId, userId } = event.payload;
  const [project] = await repo.select({ name: projects.name }).from(projects).where(and(eq(projects.id, projectId), isNull(projects.deletedAt))).limit(1);
  if (!project) return [];
  const base = {
    email: false,
    projectId,
    versionId: null,
    targetType: "project_access_request" as const,
    targetId: requestId,
    groupKey: `access:${requestId}`,
    audience: "staff" as const,
  };
  const delivery = (to: string, type: NotificationType, text: { title: string; body: string }, linkUrl: string): ResolvedDelivery => ({
    ...base,
    userId: to,
    type,
    ...text,
    text: () => text,
    linkUrl,
  });

  if (isEvent(event, "project.access_requested")) {
    const requester = await userName(repo, userId);
    const out: ResolvedDelivery[] = [];
    for (const to of await pmRecipients(repo, { projectId, requestedBy: null })) {
      if (!(await audienceOf(repo, to, { kind: "project", id: projectId }))) continue;
      const text = { title: `Access requested: ${project.name}`, body: `${requester} asked to be added to this project.` };
      out.push(delivery(to, "project_access_requested", text, "/projects"));
    }
    return out;
  }

  const actor = await loadActor(repo, { userId });
  if (!actor || actor.kind !== "member") return [];
  if (event.payload.decision === "decline") {
    const text = { title: "Access request declined", body: "Ask your project manager if you still need it." };
    // Without the project: they may not see it, and the item must stay readable.
    return [{ ...delivery(userId, "project_access_decided", text, "/projects"), projectId: null }];
  }
  if (!(await audienceOf(repo, userId, { kind: "project", id: projectId }))) return [];
  const text = { title: `Access granted: ${project.name}`, body: "You can open the project now." };
  return [delivery(userId, "project_access_decided", text, `/projects/${encodeURIComponent(projectId)}`)];
}

const STORAGE_TEXT = {
  warning_80: () => ({ title: "Storage usage is high", body: "The workspace has used 80% of its included storage." }),
  limit_100: () => ({
    title: "Storage limit reached",
    body: "The workspace has used all of its included storage. Add storage to keep uploading.",
  }),
  blocked_110: (overage: boolean) => ({
    title: "Storage is full",
    body: overage
      ? "The workspace is past its storage limit. Uploads continue as paid overage."
      : "Uploads are blocked until you add storage or free some space.",
  }),
} as const;

/** To the owners, as long as they may still read billing. */
async function ownerDeliveries(
  repo: ScopedRepository,
  items: readonly { type: "storage_alert" | "billing" | "payment_overdue"; title: string; body: string; groupKey: string; email?: boolean }[],
): Promise<ResolvedDelivery[]> {
  const resource: ResourceRef = { kind: "workspace", id: repo.workspaceId };
  const owners = await repo
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.role, "agency_owner"));
  const out: ResolvedDelivery[] = [];
  for (const { userId } of owners) {
    const actor = await loadActor(repo, { userId });
    if (!actor || !authorize(await loadPolicyContext(repo, actor), resource, "view_billing").allow) continue;
    for (const { email = false, ...item } of items) {
      out.push({
        ...item,
        email,
        userId,
        projectId: null,
        versionId: null,
        targetType: "workspace",
        targetId: repo.workspaceId,
        audience: "staff",
        text: () => item,
        linkUrl: "/billing",
      });
    }
  }
  return out;
}

/** Storage alerts (B7-PLAN §5.5). */
async function storageDeliveries(
  repo: ScopedRepository,
  event: ConsumerEvent<"workspace.storage_level_raised">,
): Promise<ResolvedDelivery[]> {
  const [workspace] = await repo.select({ planConfig: workspaces.planConfig }).from(workspaces).limit(1);
  if (!workspace) return [];
  const text = STORAGE_TEXT[event.payload.level](workspace.planConfig.overageEnabled);
  return ownerDeliveries(repo, [{ type: "storage_alert", ...text, groupKey: `storage:${repo.workspaceId}`, email: true }]);
}

type BillingEvent =
  | ConsumerEvent<"billing.invoice_issued">
  | ConsumerEvent<"billing.payment_confirmed">
  | ConsumerEvent<"billing.payment_failed">
  | ConsumerEvent<"billing.payment_due">
  | ConsumerEvent<"billing.grace_reminder">
  | ConsumerEvent<"billing.invoice_voided">
  | ConsumerEvent<"billing.grace_extended">
  | ConsumerEvent<"workspace.grace_ended">;

const onDay = (instant: string | Date) =>
  `${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(instant))} (UTC)`;

/** What the owners hear about their invoices: in the Inbox, and the reminders of an overdue one by email too. */
async function billingDeliveries(repo: ScopedRepository, event: BillingEvent): Promise<ResolvedDelivery[]> {
  if (isEvent(event, "workspace.grace_ended")) {
    const [unpaid] = counted(event.payload.invoiceIds.length, "unpaid invoice");
    const body = `The grace period of ${GRACE_PERIOD_DAYS} days ended with ${unpaid}. Uploads, edits and comments are paused until the payment is confirmed. Existing files and playback stay available.`;
    return ownerDeliveries(repo, [{ type: "payment_overdue", title: "Workspace is now read-only", body, groupKey: `billing:${repo.workspaceId}` }]);
  }
  const { invoiceId } = event.payload;
  const groupKey = `billing:${invoiceId}`;
  if (isEvent(event, "billing.payment_confirmed")) {
    const { restored, storageGb } = event.payload;
    return ownerDeliveries(repo, [
      {
        type: "billing",
        title: restored ? "Payment confirmed — workspace access restored" : "Payment confirmed",
        body: restored
          ? "The outstanding invoice was paid. Uploads, edits and comments are available again."
          : "The invoice was paid and recorded on your workspace account.",
        groupKey,
        // With the receipt on the billing page; a mail holds no payment address.
        email: true,
      },
      ...(storageGb === null
        ? []
        : [
            {
              type: "storage_alert" as const,
              title: "Storage capacity added",
              body: `${storageGb} GB was added to the workspace storage entitlement.`,
              groupKey: `storage:${repo.workspaceId}`,
            },
          ]),
    ]);
  }
  if (isEvent(event, "billing.invoice_voided")) {
    const body = `Invoice ${invoiceId} was cancelled by support. You do not have to pay it.`;
    return ownerDeliveries(repo, [{ type: "billing", title: "Invoice cancelled", body, groupKey }]);
  }
  if (isEvent(event, "billing.invoice_issued")) {
    const [invoice] = await repo
      .select({ number: workspaceInvoices.number, dueAt: workspaceInvoices.dueAt })
      .from(workspaceInvoices)
      .where(and(eq(workspaceInvoices.id, invoiceId), inArray(workspaceInvoices.status, ["open", "overdue"])))
      .limit(1);
    if (!invoice) return [];
    const body = `Invoice ${invoice.number ?? invoiceId} is ready. Pay it from the billing page by ${onDay(invoice.dueAt)}.`;
    return ownerDeliveries(repo, [{ type: "billing", title: "New invoice", body, groupKey, email: true }]);
  }
  // Nobody is chased for what was paid or voided meanwhile.
  const [owed] = await repo
    .select({ locksAt: invoiceLocksAt(), status: workspaces.status })
    .from(workspaceInvoices)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvoices.workspaceId))
    .where(and(eq(workspaceInvoices.id, invoiceId), inArray(workspaceInvoices.status, ["open", "overdue"])))
    .limit(1);
  if (!owed) return [];
  if (isEvent(event, "billing.payment_failed")) {
    const body = `The payment for invoice ${invoiceId} did not go through. Update the payment method to keep the workspace writable during the grace period.`;
    return ownerDeliveries(repo, [{ type: "payment_overdue", title: "Payment failed", body, groupKey }]);
  }
  if (isEvent(event, "billing.grace_extended")) {
    const locks = `Invoice ${invoiceId} is still unpaid, and does not make the workspace read-only before ${onDay(event.payload.until)}.`;
    const body = isWorkspaceWritable(owed.status) ? locks : `${locks} The workspace is still read-only: contact support to have it opened.`;
    return ownerDeliveries(repo, [{ type: "billing", title: "More time to pay", body, groupKey }]);
  }
  if (isEvent(event, "billing.grace_reminder")) {
    // Delivered late: `workspace.grace_ended` tells of the lock.
    if (!isWorkspaceWritable(owed.status) || new Date(owed.locksAt) <= new Date()) return [];
    const title = event.payload.kind === "overdue" ? "Payment overdue — grace period running" : "Pay soon to keep the workspace writable";
    const body = `Invoice ${invoiceId} is overdue. If it is still unpaid on ${onDay(owed.locksAt)}, the workspace becomes read-only until the payment is confirmed.`;
    return ownerDeliveries(repo, [{ type: "payment_overdue", title, body, groupKey, email: true }]);
  }
  const [due] = counted(event.payload.daysLeft, "day");
  return ownerDeliveries(repo, [
    {
      type: "payment_overdue",
      title: due ? `Invoice due in ${due}` : "Payment overdue — grace period running",
      body: due
        ? `Payment for invoice ${invoiceId} is due in ${due}. The workspace stays writable until the grace period ends.`
        : `Payment for invoice ${invoiceId} is overdue. After ${GRACE_PERIOD_DAYS} days the workspace becomes read-only until the payment is confirmed.`,
      groupKey,
    },
  ]);
}

/**
 * Chat: a direct message tells the others in it, any other the people it names;
 * each only while they may open the channel (CV0).
 */
async function chatDeliveries(repo: ScopedRepository, event: ConsumerEvent<"chat.message_created">): Promise<ResolvedDelivery[]> {
  const { messageId, mentionedUserIds } = event.payload;
  const [row] = await repo
    .select({ body: messages.body, authorId: messages.authorUserId, channel: channels })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(and(eq(messages.id, messageId), isNull(messages.deletedAt)))
    .limit(1);
  if (!row) return [];
  const { channel, authorId } = row;
  const dm = channel.kind === "dm";
  const peers = dm ? await repo.select({ userId: channelMembers.userId }).from(channelMembers).where(eq(channelMembers.channelId, channel.id)) : [];
  const meant = (dm ? peers.map((peer) => peer.userId) : mentionedUserIds).filter((userId) => userId !== authorId);
  const readers = meant.length === 0 ? [] : await chatChannelReaders(repo, channel.id, { userIds: meant });
  const author = await userName(repo, authorId);
  const text = { title: dm ? `New message from ${author}` : `${author} mentioned you in #${channel.name}`, body: excerpt(row.body) };
  return readers.map(({ userId, role }) => {
    // The client has the portal; `/chat` is the team's page.
    const client = role === "client_reviewer";
    return {
      userId,
      type: dm ? "dm" : "mention",
      email: true,
      projectId: channel.projectId,
      versionId: null,
      targetType: "channel",
      targetId: channel.id,
      groupKey: conversationOf(event)!,
      audience: client ? "client" : "staff",
      ...text,
      text: () => text,
      linkUrl: `${client ? "/portal" : "/chat"}?channelId=${encodeURIComponent(channel.id)}`,
    };
  });
}

function refsFor({ kind, id }: ResourceRef) {
  if (kind === "project") return { projectIds: [id] };
  if (kind === "task") return { taskIds: [id] };
  if (kind === "comment") return { commentIds: [id] };
  if (kind === "canvas_publication") return { canvasPublicationIds: [id] };
  return kind === "version" ? { versionIds: [id] } : { requestIds: [id] };
}

/** Who may see the target now, and as what; null when they may not. */
async function audienceOf(repo: ScopedRepository, userId: string, resource: ResourceRef): Promise<Audience | null> {
  const actor = await loadActor(repo, { userId });
  if (!actor || (actor.kind !== "member" && actor.kind !== "client")) return null;
  const ctx = await loadPolicyContext(repo, actor, refsFor(resource));
  if (!authorize(ctx, resource, "view").allow) return null;
  return actor.kind === "client" ? "client" : "staff";
}

/**
 * The event's deliveries, minus the actor, minus anyone who can no longer see
 * the target, one per recipient and type, with text and link for their audience.
 */
export async function resolveDeliveries(repo: ScopedRepository, event: ConsumerEvent): Promise<ResolvedDelivery[]> {
  if (isEvent(event, "project.access_requested") || isEvent(event, "project.access_decided")) {
    return accessDeliveries(repo, event);
  }
  if (isEvent(event, "workspace.storage_level_raised")) return storageDeliveries(repo, event);
  if (isEvent(event, "chat.message_created")) return chatDeliveries(repo, event);
  if (
    isEvent(event, "billing.invoice_issued") ||
    isEvent(event, "billing.payment_confirmed") ||
    isEvent(event, "billing.payment_failed") ||
    isEvent(event, "billing.payment_due") ||
    isEvent(event, "billing.grace_reminder") ||
    isEvent(event, "billing.invoice_voided") ||
    isEvent(event, "billing.grace_extended") ||
    isEvent(event, "workspace.grace_ended")
  ) {
    return billingDeliveries(repo, event);
  }
  const planned = await intents(repo, event);
  if (!planned) return [];
  const actorUserId = event.actor && (event.actor.kind === "member" || event.actor.kind === "client") ? event.actor.id : null;
  const audiences = new Map<string, Audience | null>();
  const seen = new Set<string>();
  const out: ResolvedDelivery[] = [];
  for (const intent of planned.list) {
    if (intent.userId === actorUserId && !intent.alsoToActor) continue;
    const key = `${intent.userId}:${intent.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!audiences.has(intent.userId)) audiences.set(intent.userId, await audienceOf(repo, intent.userId, planned.resource));
    const audience = audiences.get(intent.userId);
    if (!audience) continue;
    const { userId, type, email, text } = intent;
    const { projectId, versionId, targetType, targetId, groupKey } = planned.refs;
    const delivery: Delivery = { userId, type, email, text, projectId, versionId, targetType, targetId, groupKey };
    out.push({ ...delivery, audience, ...intent.text(audience), linkUrl: linkFor(audience, planned.refs) });
  }
  return out;
}

/** A mail to someone without an account, about the share link they were given. */
export interface GuestMail {
  readonly email: string;
  readonly type: NotificationType;
  readonly shareLinkId: string;
  readonly tokenKeyId: string;
  readonly hasPasscode: boolean;
  readonly title: string;
  readonly body: string;
  /** They asked to get no more mails about this link. */
  readonly stopped: boolean;
}

/**
 * The guests an event writes to (B6-PLAN §6). As with members, what it is about is
 * read again now: a closed review, a seat taken back or a link that no longer
 * opens gives nothing.
 */
export async function resolveGuestMails(repo: ScopedRepository, event: ConsumerEvent): Promise<GuestMail[]> {
  if (isEvent(event, "deliverable.delivered")) return deliveredGuestMails(repo, event.payload.deliverableId);
  if (!isEvent(event, "delivery.sent_to_client")) return [];
  const { requestId, shareLinkId, guestSeatIds, deliverableId, versionId } = event.payload;
  if (shareLinkId === null || guestSeatIds.length === 0) return [];
  const [link] = await repo.select().from(shareLinks).where(eq(shareLinks.id, shareLinkId)).limit(1);
  const opens = link && link.status === "active" && link.revokedAt === null && (link.expiresAt === null || link.expiresAt > new Date());
  if (!opens || link.tokenKeyId === null) return [];
  const { tokenKeyId } = link;
  // The link of a suspended workspace opens nothing, and nothing is asked of an archived video.
  const [place] = await repo
    .select({ status: workspaces.status, isArchived: deliverables.isArchived })
    .from(deliverables)
    .innerJoin(workspaces, eq(workspaces.id, deliverables.workspaceId))
    .where(and(eq(deliverables.id, deliverableId), isNull(deliverables.deletedAt), inLiveProject(deliverables.projectId)))
    .limit(1);
  if (!place || place.status === "suspended" || place.isArchived) return [];
  const facts = await loadFacts(repo, { requestId, versionId, taskId: null });
  if (!facts) return [];
  const seats = await repo
    .select({ email: reviewRequestReviewers.guestEmail, stoppedAt: guestIdentities.emailsStoppedAt })
    .from(reviewRequestReviewers)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
    .leftJoin(guestIdentities, and(eq(guestIdentities.shareLinkId, shareLinkId), eq(guestIdentities.email, reviewRequestReviewers.guestEmail)))
    .where(
      and(
        inArray(reviewRequestReviewers.id, [...guestSeatIds]),
        eq(reviewRequestReviewers.state, "pending"),
        isNotNull(reviewRequestReviewers.guestEmail),
        eq(reviewRequests.status, "open"),
      ),
    )
    .orderBy(reviewRequestReviewers.id);
  const sender = await userName(repo, facts.requestedBy);
  return seats.map((seat) => ({
    email: seat.email!,
    type: "review_requested",
    shareLinkId,
    tokenKeyId,
    hasPasscode: link.passcodeHash !== null,
    title: `Review requested: ${facts.name}`,
    body: `${sender} asked you to review ${facts.name} v${facts.versionNumber}.`,
    stopped: seat.stoppedAt !== null,
  }));
}

/**
 * Whoever decided on the video as a guest hears once that it was delivered, by the
 * newest of their links that still shows it. Stopping the mails of that link does
 * not send them by an older one.
 */
async function deliveredGuestMails(repo: ScopedRepository, deliverableId: string): Promise<GuestMail[]> {
  const versionId = await deliveredVersion(repo, deliverableId);
  const facts = versionId && (await loadFacts(repo, { versionId, taskId: null }));
  if (!facts) return [];
  const deciders = await repo
    .select({
      email: guestIdentities.email,
      stoppedAt: guestIdentities.emailsStoppedAt,
      shareLinkId: shareLinks.id,
      tokenKeyId: shareLinks.tokenKeyId,
      passcodeHash: shareLinks.passcodeHash,
    })
    .from(reviewDecisions)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewDecisions.requestId))
    .innerJoin(guestIdentities, eq(guestIdentities.id, reviewDecisions.decidedById))
    .innerJoin(shareLinks, eq(shareLinks.id, guestIdentities.shareLinkId))
    .where(and(eq(reviewRequests.deliverableId, deliverableId), eq(reviewDecisions.decidedByKind, "guest"), isNotNull(shareLinks.tokenKeyId)))
    .orderBy(desc(reviewDecisions.createdAt), desc(reviewDecisions.id));
  const shows = new Map<string, boolean>();
  const mails = new Map<string, GuestMail>();
  for (const { email, stoppedAt, shareLinkId, tokenKeyId, passcodeHash } of deciders) {
    if (mails.has(email)) continue;
    if (!shows.has(shareLinkId)) {
      const ctx = await loadPolicyContext(repo, anonymousGuest(repo, shareLinkId), { versionIds: [versionId] });
      shows.set(shareLinkId, authorize(ctx, { kind: "version", id: versionId }, "view").allow);
    }
    if (!shows.get(shareLinkId)) continue;
    const mail = { email, type: "delivered", shareLinkId, tokenKeyId: tokenKeyId!, hasPasscode: passcodeHash !== null, stopped: stoppedAt !== null } as const;
    mails.set(email, { ...mail, ...finalFiles(facts.name) });
  }
  return [...mails.values()];
}
