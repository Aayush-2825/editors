import type { AppAuth } from "@repo/auth";
import { actorUserId, domainActorFor, toPerm, visibleTaskCondition } from "@repo/authz";
import {
  and,
  asc,
  auditLogs,
  desc,
  eq,
  generateId,
  ilike,
  lt,
  or,
  projects,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  createRepository,
  type Database,
  count,
  deliverables,
  editorLedgerEntries,
} from "@repo/db";
import {
  createTaskSchema,
  kanbanBoardQuerySchema,
  RESTRICTED_EDITOR_CATEGORIES,
  moveTaskSchema,
  taskListQuerySchema,
  updateTaskSchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { tasks as taskCommands } from "../commands/index.js";
import { ApiHttpError, isLedgerForeignKeyViolation, ledgerEntriesExist } from "../lib/errors.js";
import { orderKeyAtEnd, orderKeyAtIndex } from "../lib/order-keys.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";
import type { NotificationService } from "../services/notifications.js";

export interface TaskRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  notificationService?: NotificationService;
}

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

  /**
   * Staff list tasks (§5.6): every one for owners and PMs, otherwise those of
   * their projects and those assigned to them. A project they cannot open is 404.
   */
  async function taskList(request: FastifyRequest, projectId: string | undefined) {
    const authz = await requireRequestAuthz(deps, request);
    const policy = await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, "view_studio");
    if (projectId) await authz.authorize({ kind: "project", id: projectId }, "view");
    return { authz, repo: authz.repo, workspaceId: authz.repo.workspaceId, visible: visibleTaskCondition(policy) };
  }

  /** `_perm` for a page of tasks, from one load. */
  async function withPerm<T extends { id: string; rowVersion: number }>(authz: RequestAuthz, rows: T[]) {
    const policy = await authz.load({ taskIds: rows.map((row) => row.id) });
    return rows.map((row) => ({
      ...row,
      _perm: toPerm(authz.allowedActions(policy, { kind: "task", id: row.id }), row.rowVersion),
    }));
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
        const q = request.query;
        const { authz, repo, workspaceId, visible } = await taskList(request, q.projectId);
        const conditions = buildTaskFilters(workspaceId, q);
        if (visible) conditions.push(visible);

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
            rowVersion: tasks.rowVersion,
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
          tasks: await withPerm(authz, items),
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
        const q = request.query;
        const { authz, repo, workspaceId, visible } = await taskList(request, q.projectId);
        const statuses = await ensureWorkspaceWorkflowStatuses(repo);

        const baseFilters = buildTaskFilters(workspaceId, {
          projectId: q.projectId,
          assigneeId: q.assigneeId,
          priority: q.priority,
          search: q.search,
        });
        if (visible) baseFilters.push(visible);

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
              position: string;
              rowVersion: number;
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
              .select({ count: count() })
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
                rowVersion: tasks.rowVersion,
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

        const cards = await withPerm(authz, Object.values(columns).flatMap((column) => column.tasks));
        const byId = new Map(cards.map((card) => [card.id, card]));
        for (const column of Object.values(columns)) {
          column.tasks = column.tasks.map((task) => byId.get(task.id)!);
        }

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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const userId = actorUserId(authz.actor)!;
        const ref = { kind: "project", id: request.body.projectId } as const;
        const policy = await authz.authorize(ref, "create_task");
        const project = policy.projects.get(ref.id)!;
        // An assignee gains access to the task, so naming one is a grant.
        if (request.body.assigneeId) authz.assert(policy, ref, "assign");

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

        if (RESTRICTED_EDITOR_CATEGORIES.includes(targetStatus.systemCategory)) {
          authz.assert(policy, ref, "create_closed_task");
        }

        if (request.body.assigneeId) {
          await assertValidAssignee(workspaceId, request.body.assigneeId);
        }

        const position = await orderKeyAtEnd(repo, targetStatus.id);

        const now = new Date();
        const taskId = generateId();
        const [created] = await repo
          .insert(tasks)
          .values({
            id: taskId,
            workspaceId: workspaceId,
            projectId: project.id,
            statusId: targetStatus.id,
            assigneeId: request.body.assigneeId ?? null,
            createdById: userId,
            title: request.body.title,
            description: request.body.description ?? null,
            priority: request.body.priority,
            dueAt: request.body.dueAt ? new Date(request.body.dueAt) : null,
            position,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: workspaceId,
          actorUserId: userId,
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

        if (request.body.assigneeId && request.body.assigneeId !== userId) {
          const [author] = await repo
            .select({ name: users.name })
            .from(workspaceMembers)
            .innerJoin(users, eq(workspaceMembers.userId, users.id))
            .where(eq(workspaceMembers.userId, userId))
            .limit(1);
          const [assignee] = await repo
            .select({ id: users.id, name: users.name, email: users.email })
            .from(workspaceMembers)
            .innerJoin(users, eq(workspaceMembers.userId, users.id))
            .where(eq(workspaceMembers.userId, request.body.assigneeId))
            .limit(1);
          if (assignee) {
            await deps.notificationService?.notify({
              workspaceId: workspaceId,
              userId: assignee.id,
              type: "task_assigned",
              title: `${author?.name ?? "Someone"} assigned you "${request.body.title}"`,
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        const userId = actorUserId(authz.actor)!;
        const ref = { kind: "task", id: request.params.taskId } as const;
        const policy = await authz.authorize(ref, "update");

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
              eq(tasks.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
        }

        // Sending the current assignee back is not a change; anything else is a grant.
        if (
          request.body.assigneeId !== undefined &&
          request.body.assigneeId !== existing.task.assigneeId
        ) {
          authz.assert(policy, ref, "assign");
          if (request.body.assigneeId) {
            await assertValidAssignee(workspaceId, request.body.assigneeId);
          }
        }

        const edits = {
          ...(request.body.title !== undefined ? { title: request.body.title } : {}),
          ...(request.body.description !== undefined
            ? { description: request.body.description }
            : {}),
          ...(request.body.assigneeId !== undefined ? { assigneeId: request.body.assigneeId } : {}),
          ...(request.body.priority !== undefined ? { priority: request.body.priority } : {}),
          ...(request.body.dueAt !== undefined
            ? { dueAt: request.body.dueAt ? new Date(request.body.dueAt) : null }
            : {}),
        };

        // A status change is a state command (§4.3, §6.6); never accrues (D6).
        if (request.body.statusId && request.body.statusId !== existing.task.statusId) {
          const result = await taskCommands.transition(repo, {
            taskId: existing.task.id,
            toStatusId: request.body.statusId,
            expectedRowVersion: request.body.expectedRowVersion!,
            position: request.body.position,
            reason: request.body.reason,
            edits,
            actor: domainActorFor(authz.actor, { task: policy.tasks.get(ref.id) })!,
            workspaceStatus: policy.workspace.status,
            audit: {
              actorUserId: userId,
              ipAddress: getClientIp(request),
              userAgent: getUserAgent(request),
              action: "task.updated",
            },
          });
          return { task: result.task };
        }

        const position =
          request.body.position === undefined
            ? existing.task.position
            : await orderKeyAtIndex(repo, {
                statusId: existing.task.statusId,
                taskId: existing.task.id,
                index: request.body.position,
                current: existing.task.position,
              });

        const [updated] = await repo
          .update(tasks)
          .set({
            ...edits,
            position,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(tasks.id, existing.task.id),
              eq(tasks.workspaceId, workspaceId),
            ),
          )
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: workspaceId,
          actorUserId: userId,
          action: "task.updated",
          targetType: "task",
          targetId: existing.task.id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: { statusId: existing.task.statusId },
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const userId = actorUserId(authz.actor)!;
        const ref = { kind: "task", id: request.params.taskId } as const;
        const policy = await authz.authorize(ref, "update");

        // §4.3, §6.6: a drop in the same column is a reorder (no version check);
        // anything else is a versioned state command. Never accrues (D6).
        const { task: updated } = await taskCommands.transition(repo, {
          taskId: request.params.taskId,
          toStatusId: request.body.statusId,
          expectedRowVersion: request.body.expectedRowVersion,
          position: request.body.position,
          reason: request.body.reason,
          actor: domainActorFor(authz.actor, { task: policy.tasks.get(ref.id) })!,
          workspaceStatus: policy.workspace.status,
          audit: {
            actorUserId: userId,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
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
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "task", id: request.params.taskId }, "delete");

        // Lock order (§6.6): the task's deliverables first, then the task. Every review
        // command holds a deliverable before it reaches the task, and deleting the task
        // nulls `task_id` on those deliverables.
        const existing = await repo.transaction(async (tx) => {
          await tx
            .select({ id: deliverables.id })
            .from(deliverables)
            .where(eq(deliverables.taskId, request.params.taskId))
            .orderBy(deliverables.id)
            .for("update");
          const [locked] = await tx
            .select({ id: tasks.id, title: tasks.title })
            .from(tasks)
            .where(and(eq(tasks.id, request.params.taskId), eq(tasks.workspaceId, workspaceId)))
            .limit(1)
            .for("update");
          if (!locked) {
            throw new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
          }
          // A per-task earning is permanent (Invariant 14); the task lock holds off a new one.
          const [entry] = await tx
            .select({ id: editorLedgerEntries.id })
            .from(editorLedgerEntries)
            .where(eq(editorLedgerEntries.taskId, locked.id))
            .limit(1);
          if (entry) throw ledgerEntriesExist("task");
          await tx.delete(tasks).where(and(eq(tasks.id, locked.id), eq(tasks.workspaceId, workspaceId)));
          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            actorUserId: actorUserId(authz.actor),
            action: "task.deleted",
            targetType: "task",
            targetId: locked.id,
            ipAddress: getClientIp(request),
            userAgent: getUserAgent(request),
            metadata: { title: locked.title },
          });
          return locked;
        }).catch((error: unknown) => {
          if (isLedgerForeignKeyViolation(error)) throw ledgerEntriesExist("task");
          throw error;
        });

        return { deleted: true, taskId: existing.id };
      },
    );
  };
}
