import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, visibleTaskCondition } from "@repo/authz";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  projectMemberAssignments,
  projects,
  tasks,
  users,
  deliverables,
  versions,
  workflowStatuses,
  workspaces,
  workspaceMembers,
  createRepository,
  type Database,
  inLiveProject
} from "@repo/db";
import {
  storageHardStopBytes,
  toCsvString,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { teamNumbers } from "../lib/team-numbers.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface WorkloadRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const booleanQueryParam = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((v) => v === true || v === "true" || v === "1")
  .default(false);

export function createWorkloadRoutes(
  deps: WorkloadRoutesDeps,
): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  async function computeWorkloadData(
    workspaceId: string,
    userId: string,
    /** `view_team_workload`: everyone's numbers, not only the caller's. */
    seesEveryone: boolean,
    /** `view_billing`: storage totals are the owner's only (B7-PLAN §3). */
    seesStorage: boolean,
    myProjectsOnly: boolean,
  ) {
    const repo = repository.scoped({ workspaceId });

    const allMembers = await repo
      .select({
        id: workspaceMembers.id,
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        name: users.name,
        email: users.email,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          inArray(workspaceMembers.role, ["agency_owner", "project_manager", "editor", "scriptwriter"]),
        ),
      )
      .orderBy(asc(users.name));

    const members = seesEveryone
      ? allMembers
      : allMembers.filter((m) => m.userId === userId);

    let scopedProjectIds: string[] | null = null;
    if (myProjectsOnly) {
      const assignedRows = await repo
        .select({ projectId: projectMemberAssignments.projectId })
        .from(projectMemberAssignments)
        .innerJoin(
          workspaceMembers,
          eq(projectMemberAssignments.memberId, workspaceMembers.id),
        )
        .where(
          and(
            eq(projectMemberAssignments.workspaceId, workspaceId),
            eq(workspaceMembers.userId, userId),
          ),
        );

      const taskProjectRows = await repo
        .selectDistinct({ projectId: tasks.projectId })
        .from(tasks)
        .where(
          and(
            eq(tasks.workspaceId, workspaceId),
            eq(tasks.assigneeId, userId),
          ),
        );

      const idSet = new Set<string>([
        ...assignedRows.map((r) => r.projectId),
        ...taskProjectRows.map((r) => r.projectId),
      ]);
      scopedProjectIds = Array.from(idSet);
    }

    const taskRows =
      scopedProjectIds && scopedProjectIds.length === 0
        ? []
        : await repo
            .select({
              id: tasks.id,
              title: tasks.title,
              projectId: tasks.projectId,
              projectName: projects.name,
              assigneeId: tasks.assigneeId,
              statusLabel: workflowStatuses.label,
              systemCategory: workflowStatuses.systemCategory,
              priority: tasks.priority,
              dueAt: tasks.dueAt,
              updatedAt: tasks.updatedAt,
            })
            .from(tasks)
            .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
            .innerJoin(projects, eq(tasks.projectId, projects.id))
            .where(
              and(
                eq(tasks.workspaceId, workspaceId),
                isNull(projects.deletedAt),
                ...(scopedProjectIds
                  ? [inArray(tasks.projectId, scopedProjectIds)]
                  : []),
                ...(!seesEveryone ? [eq(tasks.assigneeId, userId)] : []),
              ),
            );

    // The numbers are the dashboard's (lib/team-numbers.ts): one definition each.
    const now = new Date();
    const numbers = await teamNumbers(
      repo,
      { userIds: members.map((m) => m.userId), ...(scopedProjectIds ? { projectIds: scopedProjectIds } : {}) },
      now,
    );
    const numbersOf = new Map(numbers.people.map((person) => [person.userId, person]));

    // Recent uploads for cadence
    const fourteenDaysAgo = new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000);
    const versionRows = await repo
      .select({ createdAt: versions.createdAt })
      .from(versions)
      .innerJoin(deliverables, eq(versions.deliverableId, deliverables.id))
      .where(
        and(
          eq(versions.workspaceId, workspaceId),
          isNull(versions.deletedAt),
          isNull(deliverables.deletedAt),
          inLiveProject(deliverables.projectId),
          ...(!seesEveryone ? [eq(versions.uploadedBy, userId)] : []),
        ),
      );

    const cadenceMap = new Map<string, number>();
    for (let d = 0; d < 14; d += 1) {
      const day = new Date(fourteenDaysAgo.getTime() + d * 24 * 60 * 60 * 1000);
      cadenceMap.set(day.toISOString().slice(0, 10), 0);
    }
    for (const v of versionRows) {
      const key = v.createdAt.toISOString().slice(0, 10);
      if (cadenceMap.has(key)) {
        cadenceMap.set(key, (cadenceMap.get(key) ?? 0) + 1);
      }
    }

    const editors = members.map((member) => {
      // Absent when the projects asked about hold none of their work.
      const person = numbersOf.get(member.userId);
      return {
        userId: member.userId,
        name: member.name,
        email: member.email,
        role: member.role,
        activeCount: person?.workload ?? 0,
        overdue: person?.overdue ?? 0,
        dueSoon: person?.dueSoon ?? 0,
        inReview: person?.inReview ?? 0,
        deliveredThisWeek: person?.deliveredThisWeek ?? 0,
        lastActivityAt: person?.lastActivityAt?.toISOString() ?? null,
        inactiveBusinessHours: person?.inactiveBusinessHours ?? 0,
        isInactive48h: person?.inactive ?? false,
      };
    });

    const summary = editors.reduce(
      (acc, e) => ({
        activeCount: acc.activeCount + e.activeCount,
        overdue: acc.overdue + e.overdue,
        dueSoon: acc.dueSoon + e.dueSoon,
        inReview: acc.inReview + e.inReview,
        deliveredThisWeek: acc.deliveredThisWeek + e.deliveredThisWeek,
        inactiveCount: acc.inactiveCount + (e.isInactive48h ? 1 : 0),
      }),
      {
        activeCount: 0,
        overdue: 0,
        dueSoon: 0,
        inReview: 0,
        deliveredThisWeek: 0,
        inactiveCount: 0,
      },
    );

    const clipsNeedingRevision = taskRows
      .filter((t) => t.systemCategory === "changes_requested")
      .slice(0, 10)
      .map((t) => ({
        taskId: t.id,
        title: t.title,
        projectId: t.projectId,
        projectName: t.projectName,
        dueAt: t.dueAt ? t.dueAt.toISOString() : null,
        updatedAt: t.updatedAt.toISOString(),
      }));

    // Who is not shown storage has neither the plan nor the total read for them.
    const [ws] = seesStorage
      ? await repo.select({ planConfig: workspaces.planConfig }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1)
      : [];
    const storage = ws && {
      usedBytes: (await repo.storageUsage()).billedBytes,
      quotaBytes: ws.planConfig.storageQuotaBytes,
      burstBytes: storageHardStopBytes(ws.planConfig),
    };

    return {
      summary,
      editors,
      uploadCadence: Array.from(cadenceMap.entries()).map(([date, count]) => ({
        date,
        count,
      })),
      clipsNeedingRevision,
      ...(storage ? { storage } : {}),
    };
  }

  /** The caller, and whether they see the whole team's work (§5.6). */
  async function caller(request: FastifyRequest) {
    const authz = await requireRequestAuthz(deps, request);
    const ref = { kind: "workspace", id: authz.repo.workspaceId } as const;
    const policy = await authz.authorize(ref, "view_studio");
    return {
      authz,
      ref,
      policy,
      userId: actorUserId(authz.actor)!,
      seesEveryone: authorize(policy, ref, "view_team_workload").allow,
    };
  }

  return async (app) => {
    app.get(
      "/api/v1/workspace/workload",
      {
        schema: {
          querystring: z.object({
            myProjectsOnly: booleanQueryParam,
          }),
        },
      },
      async (request) => {
        const { authz, ref, policy, userId, seesEveryone } = await caller(request);
        // Without it, only one's own projects.
        if (!request.query.myProjectsOnly) authz.assert(policy, ref, "view_team_workload");

        const seesStorage = authorize(policy, ref, "view_billing").allow;
        return computeWorkloadData(ref.id, userId, seesEveryone, seesStorage, request.query.myProjectsOnly);
      },
    );

    app.get(
      "/api/v1/workspace/workload/export.csv",
      {
        schema: {
          querystring: z.object({
            myProjectsOnly: booleanQueryParam,
          }),
        },
      },
      async (request, reply) => {
        const { authz, ref, policy, userId, seesEveryone } = await caller(request);
        authz.assert(policy, ref, "view_team_workload");

        const data = await computeWorkloadData(ref.id, userId, seesEveryone, false, request.query.myProjectsOnly);

        const csv = toCsvString(
          [
            "Name",
            "Email",
            "Role",
            "Active Tasks",
            "Overdue",
            "Due Soon (48h)",
            "In Review",
            "Delivered This Week",
            "Inactive Business Hours",
            "48h Inactivity Alert",
          ],
          data.editors.map((e) => [
            e.name,
            e.email,
            e.role,
            e.activeCount,
            e.overdue,
            e.dueSoon,
            e.inReview,
            e.deliveredThisWeek,
            e.inactiveBusinessHours,
            e.isInactive48h ? "YES" : "NO",
          ]),
        );

        return reply
          .header("Content-Type", "text/csv; charset=utf-8")
          .header(
            "Content-Disposition",
            'attachment; filename="workload-summary.csv"',
          )
          .send(csv);
      },
    );

    app.get(
      "/api/v1/workspace/tasks/export.csv",
      {
        schema: {
          querystring: z.object({
            projectId: z.string().trim().min(1).optional(),
            statusId: z.string().trim().min(1).optional(),
            assigneeId: z.string().trim().min(1).optional(),
          }),
        },
      },
      async (request, reply) => {
        const { authz, ref, policy, userId, seesEveryone } = await caller(request);
        const { repo } = authz;
        const { projectId } = request.query;
        if (projectId) await authz.authorize({ kind: "project", id: projectId }, "view");

        const conditions = [eq(tasks.workspaceId, ref.id)];
        const visible = visibleTaskCondition(policy);
        if (visible) conditions.push(visible);
        if (request.query.projectId) {
          conditions.push(eq(tasks.projectId, request.query.projectId));
        }
        if (request.query.statusId) {
          conditions.push(eq(tasks.statusId, request.query.statusId));
        }
        if (request.query.assigneeId) {
          conditions.push(eq(tasks.assigneeId, request.query.assigneeId));
        }
        // Without the team's workload, the export is one's own tasks.
        if (!seesEveryone) {
          conditions.push(eq(tasks.assigneeId, userId));
        }

        const rows = await repo
          .select({
            id: tasks.id,
            title: tasks.title,
            projectName: projects.name,
            statusLabel: workflowStatuses.label,
            systemCategory: workflowStatuses.systemCategory,
            priority: tasks.priority,
            assigneeName: users.name,
            dueAt: tasks.dueAt,
            updatedAt: tasks.updatedAt,
          })
          .from(tasks)
          .innerJoin(projects, eq(tasks.projectId, projects.id))
          .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
          .leftJoin(users, eq(tasks.assigneeId, users.id))
          .where(and(...conditions))
          .orderBy(desc(tasks.updatedAt))
          .limit(5000);

        const csv = toCsvString(
          [
            "Task ID",
            "Title",
            "Project",
            "Status",
            "Category",
            "Priority",
            "Assignee",
            "Due At",
            "Updated At",
          ],
          rows.map((r) => [
            r.id,
            r.title,
            r.projectName,
            r.statusLabel,
            r.systemCategory,
            r.priority,
            r.assigneeName ?? "Unassigned",
            r.dueAt ? r.dueAt.toISOString() : "",
            r.updatedAt.toISOString(),
          ]),
        );

        return reply
          .header("Content-Type", "text/csv; charset=utf-8")
          .header(
            "Content-Disposition",
            'attachment; filename="tasks-export.csv"',
          )
          .send(csv);
      },
    );
  };
}
