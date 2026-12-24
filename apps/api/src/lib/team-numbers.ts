/**
 * What each person of the team has on, each number defined once
 * (DASHBOARDS-CUSTOMISATION-PLAN §5.1): the dashboard, its drill-in and CSV,
 * Home and the workload page all read these. A fixed number of queries,
 * whatever the number of people or tasks.
 */
import {
  and,
  auditLogs,
  comments,
  countWhere,
  deliverables,
  deliveryCredit,
  eq,
  gte,
  hasField,
  inArray,
  isNotNull,
  isNull,
  latest,
  lt,
  lte,
  or,
  projectFiles,
  projects,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { businessHoursBetween, DEFAULT_INACTIVITY_BUSINESS_HOURS, startOfWeek } from "@repo/shared";

export const STUDIO_ROLES = ["agency_owner", "project_manager", "editor", "scriptwriter"] as const;
export type StudioRole = (typeof STUDIO_ROLES)[number];
export const OPEN_CATEGORIES = ["backlog", "in_progress", "in_review", "changes_requested"] as const;

export interface PersonNumbers {
  readonly userId: string;
  readonly name: string;
  readonly role: StudioRole;
  readonly inProgress: number;
  readonly inReview: number;
  readonly overdue: number;
  readonly dueSoon: number;
  readonly deliveredThisWeek: number;
  /** Open tasks. No capacity is stored, so the count is the workload. */
  readonly workload: number;
  readonly lastActivityAt: Date | null;
  readonly inactiveBusinessHours: number;
  /** Has open tasks and has done nothing for 48 working hours. */
  readonly inactive: boolean;
}

export interface TeamScope {
  readonly userIds?: readonly string[];
  readonly role?: StudioRole;
  /** Narrows the counted work, and the people to those who have some of it. */
  readonly projectIds?: readonly string[];
  readonly clientId?: string;
}

export async function workspaceZone(repo: ScopedRepository): Promise<string> {
  const [row] = await repo.select({ timeZone: workspaces.timeZone }).from(workspaces).where(eq(workspaces.id, repo.workspaceId)).limit(1);
  return row?.timeZone ?? "UTC";
}

const DUE_SOON_MS = 48 * 60 * 60 * 1000;

export async function teamNumbers(repo: ScopedRepository, scope: TeamScope = {}, now = new Date()) {
  const timeZone = await workspaceZone(repo);
  const weekStart = startOfWeek(now, timeZone);
  const narrowed = scope.projectIds !== undefined || scope.clientId !== undefined;
  const inScope = and(
    scope.projectIds ? inArray(projects.id, [...scope.projectIds]) : undefined,
    scope.clientId ? eq(projects.clientId, scope.clientId) : undefined,
  );

  const members = await repo
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, name: users.name, joinedAt: workspaceMembers.createdAt })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(
        inArray(workspaceMembers.role, scope.role ? [scope.role] : [...STUDIO_ROLES]),
        scope.userIds ? inArray(workspaceMembers.userId, [...scope.userIds]) : undefined,
      ),
    );

  const open = inArray(workflowStatuses.systemCategory, [...OPEN_CATEGORIES]);
  const worked = await repo
    .select({
      userId: tasks.assigneeId,
      inProgress: countWhere(inArray(workflowStatuses.systemCategory, ["in_progress", "changes_requested"])),
      inReview: countWhere(eq(workflowStatuses.systemCategory, "in_review")),
      overdue: countWhere(and(open, lt(tasks.dueAt, now))!),
      dueSoon: countWhere(and(open, gte(tasks.dueAt, now), lte(tasks.dueAt, new Date(now.getTime() + DUE_SOON_MS)))!),
      workload: countWhere(open),
    })
    .from(tasks)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(isNotNull(tasks.assigneeId), isNull(projects.deletedAt), inScope))
    .groupBy(tasks.assigneeId);

  const delivered = await repo
    .select({ userId: deliveryCredit, count: countWhere(gte(deliverables.deliveredAt, weekStart)) })
    .from(deliverables)
    .leftJoin(tasks, eq(tasks.id, deliverables.taskId))
    .innerJoin(projects, eq(projects.id, deliverables.projectId))
    .where(and(isNull(deliverables.deletedAt), isNull(projects.deletedAt), isNotNull(deliverables.deliveredAt), inScope))
    .groupBy(deliveryCredit);

  // What the person did themself: an upload, a comment, a task they moved. Never another's edit.
  // A PATCH moves a task only where its audit row says which status it went to.
  const uploaded = await repo
    .select({ userId: versions.uploadedBy, at: latest(versions.createdAt) })
    .from(versions)
    .groupBy(versions.uploadedBy);
  const filed = await repo
    .select({ userId: projectFiles.uploadedBy, at: latest(projectFiles.createdAt) })
    .from(projectFiles)
    .groupBy(projectFiles.uploadedBy);
  const said = await repo.select({ userId: comments.authorUserId, at: latest(comments.createdAt) }).from(comments).groupBy(comments.authorUserId);
  const moved = await repo
    .select({ userId: auditLogs.actorUserId, at: latest(auditLogs.createdAt) })
    .from(auditLogs)
    .where(or(eq(auditLogs.action, "task.moved"), and(eq(auditLogs.action, "task.updated"), hasField(auditLogs.metadata, "toStatusId"))))
    .groupBy(auditLogs.actorUserId);

  const acted = new Map<string, Date>();
  for (const { userId, at } of [...uploaded, ...filed, ...said, ...moved]) {
    if (userId && at && at > (acted.get(userId) ?? new Date(0))) acted.set(userId, at);
  }
  const workedBy = new Map(worked.map((row) => [row.userId, row]));
  const deliveredBy = new Map(delivered.map((row) => [row.userId, row.count]));

  const people: PersonNumbers[] = members
    .filter((member) => !narrowed || workedBy.has(member.userId) || deliveredBy.has(member.userId))
    .map((member) => {
      const work = workedBy.get(member.userId);
      const lastActivityAt = acted.get(member.userId) ?? null;
      const workload = work?.workload ?? 0;
      // Who never did anything has been quiet since they joined.
      const inactiveBusinessHours = workload ? businessHoursBetween(lastActivityAt ?? member.joinedAt, now, { timeZone }) : 0;
      return {
        userId: member.userId,
        name: member.name,
        role: member.role as StudioRole,
        inProgress: work?.inProgress ?? 0,
        inReview: work?.inReview ?? 0,
        overdue: work?.overdue ?? 0,
        dueSoon: work?.dueSoon ?? 0,
        deliveredThisWeek: deliveredBy.get(member.userId) ?? 0,
        workload,
        lastActivityAt,
        inactiveBusinessHours,
        inactive: inactiveBusinessHours >= DEFAULT_INACTIVITY_BUSINESS_HOURS,
      };
    });
  return { people, timeZone, weekStart };
}

export type Alert = "overdue" | "due_soon" | "inactive";
export const hasAlert: Record<Alert, (person: PersonNumbers) => boolean> = {
  overdue: (person) => person.overdue > 0,
  due_soon: (person) => person.dueSoon > 0,
  inactive: (person) => person.inactive,
};

export function summaryOf(people: readonly PersonNumbers[]) {
  const sum = (pick: (person: PersonNumbers) => number) => people.reduce((total, person) => total + pick(person), 0);
  const flagged = (alert: Alert) => people.filter(hasAlert[alert]).length;
  return {
    people: people.length,
    inProgress: sum((p) => p.inProgress),
    inReview: sum((p) => p.inReview),
    overdue: sum((p) => p.overdue),
    dueSoon: sum((p) => p.dueSoon),
    deliveredThisWeek: sum((p) => p.deliveredThisWeek),
    workload: sum((p) => p.workload),
    alerts: { overdue: flagged("overdue"), due_soon: flagged("due_soon"), inactive: flagged("inactive") },
  };
}

/** A person as the wire has them: no email, rate or payout ever. */
export function wirePerson(person: PersonNumbers) {
  const { userId, name, role, inProgress, inReview, overdue, dueSoon, deliveredThisWeek, workload, inactive } = person;
  const lastActivityAt = person.lastActivityAt?.toISOString() ?? null;
  return { userId, name, role, inProgress, inReview, overdue, dueSoon, deliveredThisWeek, workload, inactive, lastActivityAt };
}
