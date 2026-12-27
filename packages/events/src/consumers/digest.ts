/**
 * The daily digest (CONVERSATIONS-PLAN §6): one mail a day for each person and workspace,
 * from 08:00 on a weekday in their own zone. The day is claimed on their preferences row
 * before anything is sent, so two workers, or a retried job, cannot send a second.
 *
 * Every line is checked with `authorize(view)` when the mail is built.
 */
import { authorize, loadActor, loadPolicyContext } from "@repo/authz";
import {
  and,
  comments,
  createRepository,
  deliverables,
  eq,
  generateId,
  gt,
  inArray,
  isNull,
  lt,
  notificationPreferences,
  notifications,
  or,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  scriptVersions,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import { isWithinQuietHours } from "@repo/shared";

const DIGEST_HOUR = 8;
const HOUR_MS = 3_600_000;

export type DigestSection = "reviews" | "mentions" | "replies" | "tasks";

export interface DigestLine {
  readonly section: DigestSection;
  readonly text: string;
}

export interface Digest {
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly lines: readonly DigestLine[];
}

export interface DigestDeps {
  readonly db: Database;
  readonly send: (digest: Digest) => Promise<unknown>;
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
}

export interface LocalTime {
  /** `YYYY-MM-DD`. */
  readonly day: string;
  readonly hour: number;
  readonly weekday: string;
}

/** The wall clock of a zone; a zone the runtime does not know reads as UTC. */
export function localTime(instant: Date, zone: string): LocalTime {
  let format: Intl.DateTimeFormat;
  const options = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" } as const;
  try {
    format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: zone });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "UTC" });
  }
  const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]));
  return { day: `${part.year}-${part.month}-${part.day}`, hour: Number(part.hour), weekday: part.weekday! };
}

/**
 * Whether the digest may go now. Quiet hours move it later in the day; were every hour from
 * eight on quiet, it goes in the first quiet-free hour before that, so it is never dropped.
 */
export function digestDue(now: Date, zone: string, quiet: { start: number | null; end: number | null }): boolean {
  const local = localTime(now, zone);
  if (local.weekday === "Sat" || local.weekday === "Sun") return false;
  if (isWithinQuietHours(quiet.start, quiet.end, now)) return false;
  if (local.hour >= DIGEST_HOUR) return true;
  return Array.from({ length: 24 - DIGEST_HOUR }, (_, n) => DIGEST_HOUR + n).every((hour) =>
    isWithinQuietHours(quiet.start, quiet.end, new Date(now.getTime() + (hour - local.hour) * HOUR_MS)),
  );
}

interface Person {
  readonly userId: string;
  readonly role: string;
  readonly name: string;
  readonly email: string;
  readonly zone: string | null;
  readonly enabled: boolean | null;
  readonly quietStart: number | null;
  readonly quietEnd: number | null;
  readonly sentFor: string | null;
}

/** Sends the digests that are due now; answers how many went. */
export async function runDailyDigests(deps: DigestDeps): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log ?? console.error;
  const repository = createRepository(deps.db);
  let sent = 0;
  for (const { workspaceId } of await listWorkspaceIds(deps.db)) {
    const scope = repository.systemScope(workspaceId, "daily digest");
    const [workspace] = await scope.select({ name: workspaces.name, zone: workspaces.timeZone, status: workspaces.status }).from(workspaces).limit(1);
    if (!workspace || workspace.status === "suspended") continue;
    const people: Person[] = await scope
      .select({
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        name: users.name,
        email: users.email,
        zone: notificationPreferences.timeZone,
        enabled: notificationPreferences.emailDailyDigest,
        quietStart: notificationPreferences.quietHoursStart,
        quietEnd: notificationPreferences.quietHoursEnd,
        sentFor: notificationPreferences.digestSentFor,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .leftJoin(notificationPreferences, eq(notificationPreferences.userId, workspaceMembers.userId))
      .where(isNull(users.deletedAt));

    for (const person of people) {
      // A client's is off until they ask for it; the team's is on until they stop it.
      const wanted = person.role === "client_reviewer" ? person.enabled === true : person.enabled !== false;
      const zone = person.zone ?? workspace.zone;
      if (!wanted || !person.email.includes("@") || !digestDue(now, zone, { start: person.quietStart, end: person.quietEnd })) continue;
      const { day, weekday } = localTime(now, zone);
      if (person.sentFor !== null && person.sentFor >= day) continue;
      try {
        const lines = await scope.transaction(async (tx) =>
          (await claimDay(tx, person.userId, day)) ? linesFor(tx, person, { now, zone, day, weekday }) : [],
        );
        if (lines.length === 0) continue;
        try {
          await deps.send({ workspaceId, workspaceName: workspace.name, userId: person.userId, email: person.email, name: person.name, lines });
          sent += 1;
        } catch (error) {
          // Not accepted, so not sent: the next run tries again.
          await scope
            .update(notificationPreferences)
            .set({ digestSentFor: person.sentFor })
            .where(and(eq(notificationPreferences.userId, person.userId), eq(notificationPreferences.digestSentFor, day)));
          throw error;
        }
      } catch (error) {
        log(`[worker] Daily digest for ${person.userId} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return sent;
}

/** Takes the day for this person; false when it is taken. A second claimer waits for the row, then finds it so. */
async function claimDay(tx: ScopedRepository, userId: string, day: string): Promise<boolean> {
  await tx.insert(notificationPreferences).values({ id: generateId(), workspaceId: tx.workspaceId, userId, unsubscribeToken: generateId() }).onConflictDoNothing();
  const claimed = await tx
    .update(notificationPreferences)
    .set({ digestSentFor: day })
    .where(and(eq(notificationPreferences.userId, userId), or(isNull(notificationPreferences.digestSentFor), lt(notificationPreferences.digestSentFor, day))))
    .returning({ id: notificationPreferences.id });
  return claimed.length > 0;
}

interface Today {
  readonly now: Date;
  readonly zone: string;
  readonly day: string;
  readonly weekday: string;
}

/** A finished or filed task is nobody's to do. */
const CLOSED = ["approved", "delivered", "archived"];

async function linesFor(repo: ScopedRepository, person: Person, today: Today): Promise<DigestLine[]> {
  const actor = await loadActor(repo, { userId: person.userId });
  if (!actor || (actor.kind !== "member" && actor.kind !== "client")) return [];
  const team = actor.kind === "member";
  const { now } = today;

  const waiting = await repo
    .select({ id: reviewRequests.id, versionId: reviewRequests.versionId, scriptVersionId: reviewRequests.scriptVersionId })
    .from(reviewRequestReviewers)
    .innerJoin(reviewRequests, eq(reviewRequests.id, reviewRequestReviewers.requestId))
    .where(and(eq(reviewRequestReviewers.userId, person.userId), eq(reviewRequestReviewers.state, "pending"), eq(reviewRequests.status, "open")))
    .orderBy(reviewRequests.id);

  const mentions = team
    ? await repo
        .select({ commentId: comments.id, title: notifications.title })
        .from(notifications)
        .innerJoin(comments, and(eq(comments.id, notifications.targetId), isNull(comments.deletedAt)))
        .where(
          and(
            eq(notifications.userId, person.userId),
            eq(notifications.type, "mention"),
            eq(notifications.targetType, "comment"),
            isNull(notifications.readAt),
            isNull(notifications.archivedAt),
            gt(notifications.createdAt, new Date(now.getTime() - 30 * 24 * HOUR_MS)),
          ),
        )
        .orderBy(notifications.createdAt)
    : [];

  // A client hears of replies to them since the last working morning.
  const replies = team ? [] : await repliesTo(repo, person.userId, new Date(now.getTime() - (today.weekday === "Mon" ? 72 : 24) * HOUR_MS));

  const due = team
    ? (
        await repo
          .select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt, project: projects.name, status: workflowStatuses.systemCategory })
          .from(tasks)
          .innerJoin(projects, and(eq(projects.id, tasks.projectId), isNull(projects.deletedAt)))
          .innerJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
          .where(and(eq(tasks.assigneeId, person.userId), lt(tasks.dueAt, new Date(now.getTime() + 48 * HOUR_MS)), gt(tasks.dueAt, new Date(now.getTime() - 30 * 24 * HOUR_MS))))
          .orderBy(tasks.dueAt)
      ).filter((task) => !CLOSED.includes(task.status) && localTime(task.dueAt!, today.zone).day <= today.day)
    : [];

  const policy = await loadPolicyContext(repo, actor, {
    requestIds: waiting.map((row) => row.id),
    commentIds: [...mentions.map((row) => row.commentId), ...replies.map((row) => row.commentId)],
    taskIds: due.map((row) => row.id),
  });
  const may = (kind: "review_request" | "comment" | "task", id: string) => authorize(policy, { kind, id }, "view").allow;

  const lines: DigestLine[] = [];
  const asked = waiting.filter((row) => may("review_request", row.id));
  const names = await namesOf(repo, asked);
  for (const row of asked) {
    const name = names.get((row.versionId ?? row.scriptVersionId)!);
    if (name) lines.push({ section: "reviews", text: name });
  }
  for (const row of mentions) if (may("comment", row.commentId)) lines.push({ section: "mentions", text: row.title });
  for (const row of replies) if (may("comment", row.commentId)) lines.push({ section: "replies", text: `${row.author} replied: ${row.text.slice(0, 140)}` });
  for (const task of due) {
    if (!may("task", task.id)) continue;
    const overdue = localTime(task.dueAt!, today.zone).day < today.day;
    lines.push({ section: "tasks", text: `${overdue ? "Overdue" : "Due today"}: ${task.title} (${task.project})` });
  }
  return lines;
}

/** Client-audience replies by others to what this person wrote. */
async function repliesTo(repo: ScopedRepository, userId: string, since: Date) {
  const own = repo.select({ id: comments.id }).from(comments).where(eq(comments.authorUserId, userId));
  const rows = await repo
    .select({ commentId: comments.id, text: comments.plainText, authorId: comments.authorUserId, author: users.name, guest: comments.guestName })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.authorUserId))
    .where(and(inArray(comments.parentId, own), eq(comments.audience, "client"), isNull(comments.deletedAt), gt(comments.createdAt, since)))
    .orderBy(comments.createdAt);
  return rows.filter((row) => row.authorId !== userId).map((row) => ({ commentId: row.commentId, text: row.text, author: row.author ?? row.guest ?? "Someone" }));
}

/** What each request is about, by version: a video by its name, a script by the title it was published as. */
async function namesOf(repo: ScopedRepository, requests: readonly { versionId: string | null; scriptVersionId: string | null }[]) {
  const videoIds = requests.flatMap((row) => row.versionId ?? []);
  const scriptIds = requests.flatMap((row) => row.scriptVersionId ?? []);
  const videos =
    videoIds.length === 0
      ? []
      : await repo
          .select({ id: versions.id, name: deliverables.name, number: versions.versionNumber })
          .from(versions)
          .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
          .where(inArray(versions.id, videoIds));
  const published =
    scriptIds.length === 0
      ? []
      : await repo.select({ id: scriptVersions.id, name: scriptVersions.title, number: scriptVersions.versionNumber }).from(scriptVersions).where(inArray(scriptVersions.id, scriptIds));
  return new Map([...videos, ...published].map((row) => [row.id, `${row.name} v${row.number}`]));
}
