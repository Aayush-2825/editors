import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  desc,
  editorCompensationProfiles,
  editorLedgerEntries,
  eq,
  generateId,
  ilike,
  lt,
  or,
  projects,
  sql,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  createRepository,
  type Database,
} from "@repo/db";
import {
  canMutateTasks,
  canTransitionTaskCategory,
  createTaskSchema,
  INTERNAL_TENANT_ROLES,
  kanbanBoardQuerySchema,
  moveTaskSchema,
  taskListQuerySchema,
  updateTaskSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import {
  getClientIp,
  getUserAgent,
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";
import type { NotificationService } from "../services/notifications.js";

export interface TaskRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  notificationService?: NotificationService;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

function parseTaskCursor(cursor: string): { updatedAt: Date; id: string } {
  const sep = cursor.indexOf("|");
  if (sep <= 0 || sep === cursor.length - 1) {
    throw new ApiHttpError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
  }
  const iso = cursor.slice(0, sep);
  const id = cursor.slice(sep + 1);
  const updatedAt = new Date(iso);
  if (Number.isNaN(updatedAt.getTime())) {
    throw new ApiHttpError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
  }
  return { updatedAt, id };
}

function formatTaskCursor(row: { updatedAt: Date; id: string }): string {
  return `${row.updatedAt.toISOString()}|${row.id}`;
}

export function createTaskRoutes(deps: TaskRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  async function assertValidAssignee(workspaceId: string, assigneeId: string) {
    const repo = repository.scoped({ workspaceId });
    const [member] = await repo
      .select({
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, assigneeId),
        ),
      )
      .limit(1);

    if (!member) {
      throw new ApiHttpError(
        404,
        "ASSIGNEE_NOT_FOUND",
        "Assignee is not a member of this workspace.",
      );
    }
    if (member.role === "client_reviewer") {
      throw new ApiHttpError(
        400,
        "INVALID_ASSIGNEE",
        "Client reviewers cannot be assigned internal tasks.",
      );
    }
  }

  function buildTaskFilters(
    workspaceId: string,
    query: {
      projectId?: string;
      statusId?: string;
      assigneeId?: string;
      priority?: "low" | "medium" | "high" | "urgent";
      search?: string;
    },
  ) {
    const conditions = [eq(tasks.workspaceId, workspaceId)];
    if (query.projectId) conditions.push(eq(tasks.projectId, query.projectId));
    if (query.statusId) conditions.push(eq(tasks.statusId, query.statusId));
    if (query.assigneeId) conditions.push(eq(tasks.assigneeId, query.assigneeId));
    if (query.priority) conditions.push(eq(tasks.priority, query.priority));
    if (query.search) {
      conditions.push(ilike(tasks.title, `%${query.search}%`));
    }
    return conditions;
  }

  async function accrueEditorEarningIfApproved(
    workspaceId: string,
    task: {
      id: string;
      projectId: string;
      title: string;
      assigneeId: string | null;
    },
    toCategory: string,
    actorUserId: string,
  ) {
    if (toCategory !== "approved" || !task.assigneeId) return;
    const repo = repository.scoped({ workspaceId });

    const [ws] = await repo
      .select({ payoutsEnabled: workspaces.payoutsEnabled })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!ws?.payoutsEnabled) return;

    const [prof] = await repo
      .select()
      .from(editorCompensationProfiles)
      .where(
        and(
          eq(editorCompensationProfiles.workspaceId, workspaceId),
          eq(editorCompensationProfiles.userId, task.assigneeId),
        ),
      )
      .limit(1);
    if (!prof || prof.rateCents <= 0) return;

    await repo
      .insert(editorLedgerEntries)
      .values({
        id: generateId(),
        workspaceId,
        editorUserId: task.assigneeId,
        projectId: task.projectId,
        taskId: task.id,
        entryType: "earning",
        amountCents: prof.rateCents,
        currency: prof.currency,
        note: `Approved: ${task.title}`,
        createdById: actorUserId,
      })
      .onConflictDoNothing();
  }

  return async (app) => {
    app.get(
      "/api/v1/workspace/tasks",
      {
        schema: {
          querystring: taskListQuerySchema,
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
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        const q = request.query;
        const conditions = buildTaskFilters(ctx.workspaceId, q);

        if (q.cursor) {
          const parsed = parseTaskCursor(q.cursor);
          const cursorCond = or(
            lt(tasks.updatedAt, parsed.updatedAt),
            and(eq(tasks.updatedAt, parsed.updatedAt), lt(tasks.id, parsed.id)),
          );
          if (cursorCond) conditions.push(cursorCond);
        }

        const rows = await repo
          .select({
            id: tasks.id,
            workspaceId: tasks.workspaceId,
            projectId: tasks.projectId,
            projectName: projects.name,
            statusId: tasks.statusId,
            statusLabel: workflowStatuses.label,
            statusColor: workflowStatuses.color,
            systemCategory: workflowStatuses.systemCategory,
            assigneeId: tasks.assigneeId,
            assigneeName: users.name,
            createdById: tasks.createdById,
            title: tasks.title,
            description: tasks.description,
            priority: tasks.priority,
            dueAt: tasks.dueAt,
            position: tasks.position,
            createdAt: tasks.createdAt,
            updatedAt: tasks.updatedAt,
          })
          .from(tasks)
          .innerJoin(projects, eq(tasks.projectId, projects.id))
          .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
          .leftJoin(users, eq(tasks.assigneeId, users.id))
          .where(and(...conditions))
          .orderBy(desc(tasks.updatedAt), desc(tasks.id))
          .limit(q.limit + 1);

        const hasMore = rows.length > q.limit;
        const items = hasMore ? rows.slice(0, q.limit) : rows;
        const lastItem = items[items.length - 1];

        return {
          tasks: items,
          hasMore,
          nextCursor: hasMore && lastItem ? formatTaskCursor(lastItem) : null,
        };
      },
    );

    app.get(
      "/api/v1/workspace/tasks/kanban",
      {
        schema: {
          querystring: kanbanBoardQuerySchema,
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
        const repo = repository.scoped(ctx);
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        const q = request.query;
        const statuses = await ensureWorkspaceWorkflowStatuses(repo);

        const baseFilters = buildTaskFilters(ctx.workspaceId, {
          projectId: q.projectId,
          assigneeId: q.assigneeId,
          priority: q.priority,
          search: q.search,
        });

        const columns: Record<
          string,
          {
            tasks: Array<{
              id: string;
              workspaceId: string;
              projectId: string;
              projectName: string;
              statusId: string;
              statusLabel: string;
              statusColor: string;
              systemCategory: string;
              assigneeId: string | null;
              assigneeName: string | null;
              title: string;
              description: string | null;
              priority: string;
              dueAt: Date | null;
              position: number;
              createdAt: Date;
              updatedAt: Date;
            }>;
            hasMore: boolean;
            totalCount: number;
          }
        > = {};

        await Promise.all(
          statuses.map(async (status) => {
            const colWhere = and(...baseFilters, eq(tasks.statusId, status.id));

            const [countRow] = await repo
              .select({ count: sql<number>`count(*)::int` })
              .from(tasks)
              .where(colWhere);

            const colRows = await repo
              .select({
                id: tasks.id,
                workspaceId: tasks.workspaceId,
                projectId: tasks.projectId,
                projectName: projects.name,
                statusId: tasks.statusId,
                statusLabel: workflowStatuses.label,
                statusColor: workflowStatuses.color,
                systemCategory: workflowStatuses.systemCategory,
                assigneeId: tasks.assigneeId,
                assigneeName: users.name,
                title: tasks.title,
                description: tasks.description,
                priority: tasks.priority,
                dueAt: tasks.dueAt,
                position: tasks.position,
                createdAt: tasks.createdAt,
                updatedAt: tasks.updatedAt,
              })
              .from(tasks)
              .innerJoin(projects, eq(tasks.projectId, projects.id))
              .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
              .leftJoin(users, eq(tasks.assigneeId, users.id))
              .where(colWhere)
              .orderBy(asc(tasks.position), desc(tasks.updatedAt))
              .limit(q.limitPerColumn + 1);

            const hasMore = colRows.length > q.limitPerColumn;
            columns[status.id] = {
              tasks: hasMore ? colRows.slice(0, q.limitPerColumn) : colRows,
              hasMore,
              totalCount: countRow?.count ?? 0,
            };
          }),
        );

        return { statuses, columns };
      },
    );

    app.post(
      "/api/v1/workspace/tasks",
      {
        schema: {
          body: createTaskSchema,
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
        requireActiveWritableWorkspace(ctx);

        if (!canMutateTasks(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to create tasks.",
          );
        }

        const [project] = await repo
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.id, request.body.projectId),
              eq(projects.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!project) {
          throw new ApiHttpError(
            404,
            "PROJECT_NOT_FOUND",
            "Project not found in this workspace.",
          );
        }

        const statuses = await ensureWorkspaceWorkflowStatuses(repo);
        const targetStatus = request.body.statusId
          ? statuses.find((s) => s.id === request.body.statusId)
          : (statuses.find((s) => s.isDefault) ?? statuses[0]);

        if (!targetStatus) {
          throw new ApiHttpError(
            404,
            "STATUS_NOT_FOUND",
            "Workflow status not found in this workspace.",
          );
        }

        if (
          !canTransitionTaskCategory(
            ctx.role,
            targetStatus.systemCategory,
            targetStatus.systemCategory,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "WORKFLOW_TRANSITION_FORBIDDEN",
            `Your role cannot create tasks in the ${targetStatus.systemCategory} category.`,
          );
        }

        if (request.body.assigneeId) {
          await assertValidAssignee(ctx.workspaceId, request.body.assigneeId);
        }

        const [maxPosRow] = await repo
          .select({ maxPos: sql<number>`coalesce(max(${tasks.position}), -1)::int` })
          .from(tasks)
          .where(
            and(
              eq(tasks.workspaceId, ctx.workspaceId),
              eq(tasks.statusId, targetStatus.id),
            ),
          );

        const now = new Date();
        const taskId = generateId();
        const [created] = await repo
          .insert(tasks)
          .values({
            id: taskId,
            workspaceId: ctx.workspaceId,
            projectId: project.id,
            statusId: targetStatus.id,
            assigneeId: request.body.assigneeId ?? null,
            createdById: actor.userId,
            title: request.body.title,
            description: request.body.description ?? null,
            priority: request.body.priority,
            dueAt: request.body.dueAt ? new Date(request.body.dueAt) : null,
            position: (maxPosRow?.maxPos ?? -1) + 1,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "task.created",
          targetType: "task",
          targetId: taskId,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            projectId: project.id,
            statusId: targetStatus.id,
          },
        });

        if (request.body.assigneeId && request.body.assigneeId !== actor.userId) {
          const [assignee] = await repo
            .select({ id: users.id, name: users.name, email: users.email })
            .from(workspaceMembers)
            .innerJoin(users, eq(workspaceMembers.userId, users.id))
            .where(eq(workspaceMembers.userId, request.body.assigneeId))
            .limit(1);
          if (assignee) {
            await deps.notificationService?.notify({
              workspaceId: ctx.workspaceId,
              userId: assignee.id,
              type: "task_assigned",
              title: `${actor.name} assigned you "${request.body.title}"`,
              body: request.body.description?.slice(0, 140) ?? "A new task is waiting for you.",
              linkUrl: `/projects/${encodeURIComponent(project.id)}`,
              recipientEmail: assignee.email,
              recipientName: assignee.name,
              dedupeKey: `task-assigned:${taskId}:${assignee.id}`,
            });
          }
        }

        return reply.status(201).send({ task: created });
      },
    );

    app.patch(
      "/api/v1/workspace/tasks/:taskId",
      {
        schema: {
          params: z.object({ taskId: z.string().min(1) }),
          body: updateTaskSchema,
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
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canMutateTasks(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to update tasks.",
          );
        }

        const [existing] = await repo
          .select({
            task: tasks,
            fromCategory: workflowStatuses.systemCategory,
          })
          .from(tasks)
          .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
          .where(
            and(
              eq(tasks.id, request.params.taskId),
              eq(tasks.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        let nextStatusId = existing.task.statusId;
        let nextCategory = existing.fromCategory;
        if (
          request.body.statusId &&
          request.body.statusId !== existing.task.statusId
        ) {
          const [targetStatus] = await repo
            .select()
            .from(workflowStatuses)
            .where(
              and(
                eq(workflowStatuses.id, request.body.statusId),
                eq(workflowStatuses.workspaceId, ctx.workspaceId),
              ),
            )
            .limit(1);

          if (!targetStatus) {
            throw new ApiHttpError(
              404,
              "STATUS_NOT_FOUND",
              "Workflow status not found in this workspace.",
            );
          }

          if (
            !canTransitionTaskCategory(
              ctx.role,
              existing.fromCategory,
              targetStatus.systemCategory,
              ctx.isPlatformAdmin,
            )
          ) {
            throw new ApiHttpError(
              403,
              "WORKFLOW_TRANSITION_FORBIDDEN",
              "Your role cannot move tasks into or out of approved, delivered, or archived states.",
            );
          }
          nextStatusId = targetStatus.id;
          nextCategory = targetStatus.systemCategory;
        }

        if (request.body.assigneeId) {
          await assertValidAssignee(ctx.workspaceId, request.body.assigneeId);
        }

        const [updated] = await repo
          .update(tasks)
          .set({
            title: request.body.title ?? existing.task.title,
            description:
              request.body.description === undefined
                ? existing.task.description
                : request.body.description,
            statusId: nextStatusId,
            assigneeId:
              request.body.assigneeId === undefined
                ? existing.task.assigneeId
                : request.body.assigneeId,
            priority: request.body.priority ?? existing.task.priority,
            dueAt:
              request.body.dueAt === undefined
                ? existing.task.dueAt
                : request.body.dueAt
                  ? new Date(request.body.dueAt)
                  : null,
            position: request.body.position ?? existing.task.position,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(tasks.id, existing.task.id),
              eq(tasks.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        await accrueEditorEarningIfApproved(
          ctx.workspaceId,
          updated!,
          nextCategory,
          actor.userId,
        );

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "task.updated",
          targetType: "task",
          targetId: existing.task.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { statusId: nextStatusId },
        });

        return { task: updated };
      },
    );

    app.post(
      "/api/v1/workspace/tasks/:taskId/move",
      {
        schema: {
          params: z.object({ taskId: z.string().min(1) }),
          body: moveTaskSchema,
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
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canMutateTasks(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to move tasks.",
          );
        }

        const [existing] = await repo
          .select({
            task: tasks,
            fromCategory: workflowStatuses.systemCategory,
          })
          .from(tasks)
          .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
          .where(
            and(
              eq(tasks.id, request.params.taskId),
              eq(tasks.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        const [targetStatus] = await repo
          .select()
          .from(workflowStatuses)
          .where(
            and(
              eq(workflowStatuses.id, request.body.statusId),
              eq(workflowStatuses.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!targetStatus) {
          throw new ApiHttpError(
            404,
            "STATUS_NOT_FOUND",
            "Workflow status not found in this workspace.",
          );
        }

        if (
          !canTransitionTaskCategory(
            ctx.role,
            existing.fromCategory,
            targetStatus.systemCategory,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "WORKFLOW_TRANSITION_FORBIDDEN",
            "Your role cannot move tasks into or out of approved, delivered, or archived states.",
          );
        }

        const [updated] = await repo
          .update(tasks)
          .set({
            statusId: targetStatus.id,
            position: request.body.position,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(tasks.id, existing.task.id),
              eq(tasks.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        await accrueEditorEarningIfApproved(
          ctx.workspaceId,
          updated!,
          targetStatus.systemCategory,
          actor.userId,
        );

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "task.moved",
          targetType: "task",
          targetId: existing.task.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            fromStatusId: existing.task.statusId,
            toStatusId: targetStatus.id,
            fromCategory: existing.fromCategory,
            toCategory: targetStatus.systemCategory,
          },
        });

        return { task: updated };
      },
    );

    app.delete(
      "/api/v1/workspace/tasks/:taskId",
      {
        schema: {
          params: z.object({ taskId: z.string().min(1) }),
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
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canMutateTasks(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "You do not have permission to delete tasks.",
          );
        }

        const [existing] = await repo
          .select({
            id: tasks.id,
            title: tasks.title,
            systemCategory: workflowStatuses.systemCategory,
          })
          .from(tasks)
          .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
          .where(
            and(
              eq(tasks.id, request.params.taskId),
              eq(tasks.workspaceId, ctx.workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        if (
          !canTransitionTaskCategory(
            ctx.role,
            existing.systemCategory,
            existing.systemCategory,
            ctx.isPlatformAdmin,
          )
        ) {
          throw new ApiHttpError(
            403,
            "WORKFLOW_TRANSITION_FORBIDDEN",
            "Your role cannot delete tasks in approved, delivered, or archived states.",
          );
        }

        await repo
          .delete(tasks)
          .where(
            and(eq(tasks.id, existing.id), eq(tasks.workspaceId, ctx.workspaceId)),
          );

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          action: "task.deleted",
          targetType: "task",
          targetId: existing.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { title: existing.title },
        });

        return { deleted: true, taskId: existing.id };
      },
    );
  };
}
