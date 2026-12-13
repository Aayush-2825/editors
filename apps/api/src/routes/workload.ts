import {
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  projectMemberAssignments,
  projects,
  sql,
  tasks,
  uploadReservations,
  users,
  videoAssets,
  videoVersions,
  workflowStatuses,
  workspaces,
  workspaceMembers,
  createRepository,
  type Database,
} from "@repo/db";
import {
  businessHoursBetween,
  canManageProjectsAndWorkflow,
  DEFAULT_INACTIVITY_BUSINESS_HOURS,
  INTERNAL_TENANT_ROLES,
  toCsvString,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface WorkloadRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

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
    actorUserId: string,
    actorRole: WorkspaceRole | null,
    isPlatformAdmin: boolean,
    myProjectsOnly: boolean,
  ) {
    const isManager = canManageProjectsAndWorkflow(actorRole, isPlatformAdmin);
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

    const members = isManager
      ? allMembers
      : allMembers.filter((m) => m.userId === actorUserId);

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
            eq(workspaceMembers.userId, actorUserId),
          ),
        );

      const taskProjectRows = await repo
        .selectDistinct({ projectId: tasks.projectId })
        .from(tasks)
        .where(
          and(
            eq(tasks.workspaceId, workspaceId),
            eq(tasks.assigneeId, actorUserId),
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
                ...(!isManager ? [eq(tasks.assigneeId, actorUserId)] : []),
              ),
            );

    const now = new Date();
    const dueSoonCutoff = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    // Recent uploads for cadence + inactivity
    const fourteenDaysAgo = new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000);
    const versionRows = await repo
      .select({
        id: videoVersions.id,
        createdById: videoVersions.createdById,
        createdAt: videoVersions.createdAt,
        assetId: videoAssets.id,
        assetTitle: videoAssets.title,
        projectId: videoAssets.projectId,
      })
      .from(videoVersions)
      .innerJoin(videoAssets, eq(videoVersions.assetId, videoAssets.id))
      .where(
        and(
          eq(videoVersions.workspaceId, workspaceId),
          isNull(videoVersions.deletedAt),
          isNull(videoAssets.deletedAt),
          ...(!isManager ? [eq(videoVersions.createdById, actorUserId)] : []),
        ),
      )
      .orderBy(desc(videoVersions.createdAt));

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

    const visibleMembers = isManager
      ? members
      : members.filter((m) => m.userId === actorUserId);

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
        total: sql<number>`coalesce(sum(${videoVersions.fileSizeBytes}), 0)::bigint`,
      })
      .from(videoVersions)
      .where(eq(videoVersions.workspaceId, workspaceId));

    const [reservedRow] = await repo
      .select({
        total: sql<number>`coalesce(sum(${uploadReservations.reservedBytes}), 0)::bigint`,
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        if (
          !canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin) &&
          !request.query.myProjectsOnly
        ) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Studio-wide workload is restricted to owners and project managers.",
          );
        }

        return computeWorkloadData(
          ctx.workspaceId,
          actor.userId,
          ctx.role,
          ctx.isPlatformAdmin,
          request.query.myProjectsOnly,
        );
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Workload CSV export is restricted to owners and project managers.",
          );
        }

        const data = await computeWorkloadData(
          ctx.workspaceId,
          actor.userId,
          ctx.role,
          ctx.isPlatformAdmin,
          request.query.myProjectsOnly,
        );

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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        const isManager = canManageProjectsAndWorkflow(
          ctx.role,
          ctx.isPlatformAdmin,
        );

        const conditions = [eq(tasks.workspaceId, ctx.workspaceId)];
        if (request.query.projectId) {
          conditions.push(eq(tasks.projectId, request.query.projectId));
        }
        if (request.query.statusId) {
          conditions.push(eq(tasks.statusId, request.query.statusId));
        }
        if (request.query.assigneeId) {
          conditions.push(eq(tasks.assigneeId, request.query.assigneeId));
        }
        if (!isManager) {
          conditions.push(eq(tasks.assigneeId, actor.userId));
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
