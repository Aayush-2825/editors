/**
 * Who a comment may mention (CONVERSATIONS-PLAN §3): the people who may see that comment,
 * for a client cut further to the ones the client already deals with. Each person is judged
 * by `authorize(view)` itself on the comment as it would be, so the list cannot drift from
 * what people read. The list and the check on submit are this one function, and it asks the
 * same questions whoever is named, so an answer never tells an unknown person from an
 * unseen one. A fixed number of queries whatever the number of people.
 */
import {
  and,
  clientProjectAccess,
  comments,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  projectMemberAssignments,
  publishedScriptVersion,
  scriptMembers,
  scriptVersions,
  users,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { PROCESSING_STATUSES, type CommentAudience } from "@repo/shared";
import { isManager, MEMBER_ROLES, type Actor, type ClientActor, type MemberActor } from "../actor.js";
import { authorize } from "../authorize.js";
import type { CommentFacts, PolicyContext } from "../policy-context.js";
import { loadPolicyContext } from "./context.js";

/** What the comment is, or will be, about. */
export interface MentionSubject {
  readonly kind: "version" | "script_version" | "task" | "script";
  readonly id: string;
}

export interface MentionCandidate {
  readonly userId: string;
  readonly name: string;
  readonly role: string;
  readonly kind: "team" | "client";
}

export type MentionAuthor = MemberActor | ClientActor;

/** A comment on a task or beside a live draft is the team's (D9), and a client writes to the client alone. */
const audienceFor = (author: MentionAuthor, subject: MentionSubject, asked: CommentAudience): CommentAudience =>
  subject.kind === "task" || subject.kind === "script" ? "internal" : author.kind === "client" ? "client" : asked;

/** A name is shown as it is, unless it holds an address: nothing here may give one away. */
export const shownName = (name: string): string => name.replace(/([^\s@<>()]+)@[^\s<>()]+/g, "$1");

const REFS = { version: "versionIds", script_version: "scriptVersionIds", task: "taskIds", script: "scriptIds" } as const;
/** The comment that does not exist yet. */
const PROBE = "(new comment)";

/** The rows above the subject, as the comment on it would stand. */
function placeOf(ctx: PolicyContext, subject: MentionSubject) {
  const none = { versionId: null, taskId: null, scriptId: null, scriptVersionId: null };
  switch (subject.kind) {
    case "version": {
      const version = ctx.versions.get(subject.id);
      const deliverable = version && ctx.deliverables.get(version.deliverableId);
      return deliverable && { ...none, versionId: subject.id, projectId: deliverable.projectId, task: deliverable.taskId };
    }
    case "task": {
      const task = ctx.tasks.get(subject.id);
      return task && { ...none, taskId: subject.id, projectId: task.projectId, task: subject.id };
    }
    case "script": {
      const script = ctx.scripts.get(subject.id);
      return script && { ...none, scriptId: subject.id, projectId: script.projectId, task: null };
    }
    case "script_version": {
      const scriptId = ctx.scriptVersions.get(subject.id)?.scriptId;
      const script = scriptId === undefined ? undefined : ctx.scripts.get(scriptId);
      return script && { ...none, scriptId: script.id, scriptVersionId: subject.id, projectId: script.projectId, task: null };
    }
  }
}

/**
 * The team who already wrote to the client about this video, or about this script, on a
 * version the client still sees: a name from a hidden one would tell them of it.
 */
async function wroteToClient(
  repo: ScopedRepository,
  place: { versionId: string | null; scriptId: string | null },
  /** The project's company: a name from another's thread would tell them of it. */
  company: string | null,
): Promise<Set<string>> {
  const about =
    place.versionId !== null
      ? inArray(
          comments.versionId,
          repo
            .select({ id: versions.id })
            .from(versions)
            .where(
              and(
                inArray(versions.deliverableId, repo.select({ id: versions.deliverableId }).from(versions).where(eq(versions.id, place.versionId))),
                eq(versions.isClientVisible, true),
                isNull(versions.deletedAt),
                inArray(versions.processingStatus, PROCESSING_STATUSES.filter((status) => status !== "trashed")),
              ),
            ),
        )
      : inArray(
          comments.scriptVersionId,
          repo
            .select({ id: scriptVersions.id })
            .from(scriptVersions)
            .where(and(eq(scriptVersions.scriptId, place.scriptId!), eq(scriptVersions.isClientVisible, true), publishedScriptVersion())),
        );
  const rows = await repo
    .select({ userId: comments.authorUserId })
    .from(comments)
    .where(
      and(
        about,
        or(isNull(comments.clientId), company === null ? undefined : eq(comments.clientId, company)),
        eq(comments.audience, "client"),
        isNotNull(comments.authorUserId),
        isNull(comments.deletedAt),
      ),
    );
  return new Set(rows.map((row) => row.userId!));
}

export async function loadMentionCandidates(
  repo: ScopedRepository,
  author: MentionAuthor,
  subject: MentionSubject,
  asked: CommentAudience,
): Promise<MentionCandidate[]> {
  const audience = audienceFor(author, subject, asked);
  const ctx = await loadPolicyContext(repo, author, { [REFS[subject.kind]]: [subject.id] });
  const place = placeOf(ctx, subject);
  if (!place) return [];
  const { projectId, task, versionId, taskId, scriptId, scriptVersionId } = place;

  const [rows, shared, wrote] = await Promise.all([
    repo
      .select({
        userId: workspaceMembers.userId,
        name: users.name,
        role: workspaceMembers.role,
        clientId: workspaceMembers.clientId,
        epoch: workspaceMembers.permissionEpoch,
        assigned: projectMemberAssignments.projectId,
        granted: clientProjectAccess.projectId,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      // At most one row per member: an assignment and a grant are unique per member and project.
      .leftJoin(
        projectMemberAssignments,
        and(eq(projectMemberAssignments.memberId, workspaceMembers.id), eq(projectMemberAssignments.projectId, projectId ?? "")),
      )
      .leftJoin(
        clientProjectAccess,
        and(eq(clientProjectAccess.memberId, workspaceMembers.id), eq(clientProjectAccess.projectId, projectId ?? "")),
      )
      .where(isNull(users.deletedAt)),
    scriptId === null ? [] : repo.select({ userId: scriptMembers.userId }).from(scriptMembers).where(eq(scriptMembers.scriptId, scriptId)),
    author.kind === "client" ? wroteToClient(repo, place, ctx.projects.get(projectId ?? "")?.clientId ?? null) : new Set<string>(),
  ]);
  // Who the task of the video, or the task itself, is assigned to: the one way in without the project.
  const assignee = task === null ? null : (ctx.tasks.get(task)?.assigneeId ?? null);
  const sharedWith = new Set(shared.map((row) => row.userId));
  const comment: CommentFacts = {
    id: PROBE,
    versionId,
    taskId,
    scriptId,
    scriptVersionId,
    audience,
    authorUserId: author.userId,
    guestIdentityId: null,
    deleted: false,
  };

  const found: MentionCandidate[] = [];
  for (const row of rows) {
    const { userId, epoch } = row;
    const role = MEMBER_ROLES.find((known) => known === row.role);
    // The actors `loadActor` would build for these rows.
    const actor: Actor | null =
      row.role === "client_reviewer"
        ? row.clientId === null
          ? null
          : { kind: "client", userId, workspaceId: repo.workspaceId, clientId: row.clientId, epoch }
        : role
          ? { kind: "member", userId, workspaceId: repo.workspaceId, role, epoch }
          : null;
    if (!actor) continue;
    const theirs = actor.kind === "client" ? row.granted : row.assigned;
    const sees = authorize(
      {
        ...ctx,
        actor,
        memberProjectIds: isManager(actor) ? null : new Set(theirs === null ? [] : [theirs]),
        assignedTaskIds: new Set(task !== null && assignee === userId && actor.kind === "member" && !isManager(actor) ? [task] : []),
        taskProjectIds: new Set(),
        scripts: new Map([...ctx.scripts].map(([id, script]) => [id, { ...script, isMember: sharedWith.has(userId) }])),
        comments: new Map([[PROBE, comment]]),
      },
      { kind: "comment", id: PROBE },
      "view",
    ).allow;
    if (!sees) continue;
    // Of those, a client may name the managers, the team who wrote to them here, and their own colleagues.
    if (author.kind === "client") {
      const known = actor.kind === "client" ? actor.clientId === author.clientId : isManager(actor) || wrote.has(userId);
      if (!known) continue;
    }
    found.push({ userId, name: shownName(row.name), role: row.role, kind: actor.kind === "client" ? "client" : "team" });
  }
  // Sorted here, so the order does not depend on the database's collation.
  return found.sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}
