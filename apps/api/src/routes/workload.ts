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
  uploadReservations,
  users,
  deliverables,
  versions,
  workflowStatuses,
  workspaces,
  workspaceMembers,
  createRepository,
  type Database,
  sumOrZero,
} from "@repo/db";
import {
  businessHoursBetween,
  DEFAULT_INACTIVITY_BUSINESS_HOURS,
  toCsvString,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface WorkloadRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const TERMINAL_CATEGORIES = new Set(["approved", "delivered", "archived"]);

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
    myProjectsOnly: boolean,
  ) {
    const repo = repository.scoped({ workspaceId });

    const [ws] = await repo
      .select({ planConfig: workspaces.planConfig })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);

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
                ...(scopedProjectIds
                  ? [inArray(tasks.projectId, scopedProjectIds)]
                  : []),
                ...(!seesEveryone ? [eq(tasks.assigneeId, userId)] : []),
              ),
            );

    const now = new Date();
    const dueSoonCutoff = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    // Recent uploads for cadence + inactivity
    const fourteenDaysAgo = new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000);
    const versionRows = await repo
      .select({
        id: versions.id,
        createdById: versions.uploadedBy,
        createdAt: versions.createdAt,
        assetId: deliverables.id,
        assetTitle: deliverables.name,
        projectId: deliverables.projectId,
      })
      .from(versions)
      .innerJoin(deliverables, eq(versions.deliverableId, deliverables.id))
      .where(
        and(
          eq(versions.workspaceId, workspaceId),
          isNull(versions.deletedAt),
          isNull(deliverables.deletedAt),
          ...(!seesEveryone ? [eq(versions.uploadedBy, userId)] : []),
        ),
      )
      .orderBy(desc(versions.createdAt));

    const lastUploadByUser = new Map<string, Date>();
    const cadenceMap = new Map<string, number>();
    for (let d = 0; d < 14; d += 1) {
      const day = new Date(fourteenDaysAgo.getTime() + d * 24 * 60 * 60 * 1000);
      cadenceMap.set(day.toISOString().slice(0, 10), 0);
    }
    for (const v of versionRows) {
      if (v.createdById) {
        const prev = lastUploadByUser.get(v.createdById);
        if (!prev || v.createdAt > prev) {
          lastUploadByUser.set(v.createdById, v.createdAt);
        }
      }
      const key = v.createdAt.toISOString().slice(0, 10);
      if (cadenceMap.has(key)) {
        cadenceMap.set(key, (cadenceMap.get(key) ?? 0) + 1);
      }
    }

    const visibleMembers = seesEveryone
      ? members
      : members.filter((m) => m.userId === userId);

    const editors = visibleMembers.map((member) => {
      const memberTasks = taskRows.filter((t) => t.assigneeId === member.userId);
      let activeCount = 0;
      let overdue = 0;
      let dueSoon = 0;
      let inReview = 0;
      let deliveredThisWeek = 0;
      let lastActivity: Date | null = lastUploadByUser.get(member.userId) ?? null;

      for (const t of memberTasks) {
        if (!lastActivity || t.updatedAt > lastActivity) {
          lastActivity = t.updatedAt;
        }
        const isTerminal = TERMINAL_CATEGORIES.has(t.systemCategory);
        if (!isTerminal) {
          activeCount += 1;
          if (t.dueAt) {
            if (t.dueAt < now) {
              overdue += 1;
            } else if (t.dueAt <= dueSoonCutoff) {
              dueSoon += 1;
            }
          }
        }
        if (t.systemCategory === "in_review") {
          inReview += 1;
        }
        if (
          (t.systemCategory === "delivered" || t.systemCategory === "approved") &&
          t.updatedAt >= weekAgo
        ) {
          deliveredThisWeek += 1;
        }
      }

      const inactiveBusinessHours = lastActivity
        ? businessHoursBetween(lastActivity, now, { timeZone: "UTC" })
        : 0;
      const isInactive48h =
        activeCount > 0 &&
        inactiveBusinessHours >= DEFAULT_INACTIVITY_BUSINESS_HOURS;

      return {
        userId: member.userId,
        name: member.name,
        email: member.email,
        role: member.role,
        activeCount,
        overdue,
        dueSoon,
        inReview,
        deliveredThisWeek,
        lastActivityAt: lastActivity ? lastActivity.toISOString() : null,
        inactiveBusinessHours,
        isInactive48h,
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

    const [billedRow] = await repo
      .select({
        total: sumOrZero(versions.sizeBytes),
      })
      .from(versions)
      .where(eq(versions.workspaceId, workspaceId));

    const [reservedRow] = await repo
      .select({
        total: sumOrZero(uploadReservations.reservedBytes),
      })
      .from(uploadReservations)
      .where(
        and(
          eq(uploadReservations.workspaceId, workspaceId),
          eq(uploadReservations.status, "reserved"),
        ),
      );

    const usedBytes = Number(billedRow?.total ?? 0) + Number(reservedRow?.total ?? 0);
    const quotaBytes = ws?.planConfig.storageQuotaBytes ?? 500_000_000_000;
    const burstBytes = Math.floor(
      quotaBytes * (1 + (ws?.planConfig.burstPercent ?? 10) / 100),
    );

    return {
      summary,
      editors,
      uploadCadence: Array.from(cadenceMap.entries()).map(([date, count]) => ({
        date,
        count,
      })),
      clipsNeedingRevision,
      storage: {
        usedBytes,
        quotaBytes,
        burstBytes,
      },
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

        return computeWorkloadData(ref.id, userId, seesEveryone, request.query.myProjectsOnly);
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

        const data = await computeWorkloadData(ref.id, userId, seesEveryone, request.query.myProjectsOnly);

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
