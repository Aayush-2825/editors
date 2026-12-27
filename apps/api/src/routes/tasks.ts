import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, domainActorFor, loadViewData, toPerm, toStaffView, visibleDeliverableCondition, visibleTaskCondition, type PolicyContext } from "@repo/authz";
import {
  and,
  auditLogs,
  comments,
  desc,
  eq,
  generateId,
  ilike,
  isNull,
  keyset,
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
  inArray,
  taskPlace,
  textId,
  versions,
} from "@repo/db";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import {
  commentPageQuerySchema,
  createTaskCommentSchema,
  createTaskSchema,
  kanbanBoardQuerySchema,
  kanbanColumnQuerySchema,
  reorderTaskSchema,
  transitionTaskSchema,
  RESTRICTED_EDITOR_CATEGORIES,
  moveTaskSchema,
  taskListQuerySchema,
  updateTaskSchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { createComment } from "../commands/comments.js";
import { tasks as taskCommands } from "../commands/index.js";
import { derivedKeyOrNull } from "../lib/derived-keys.js";
import { toTaskWire } from "../lib/media-wire.js";
import { announceAssignee } from "../commands/tasks.js";
import { ApiHttpError, isLedgerForeignKeyViolation, ledgerEntriesExist } from "../lib/errors.js";
import { orderKeyAtEnd } from "../lib/order-keys.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";
import { mentionCandidates, mentionsBy } from "../commands/mentions.js";
import { mentionCandidatesQuerySchema } from "@repo/shared";
import type { MentionAuthor } from "@repo/authz";

export interface TaskRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  /** Signs the posters on board cards; without it they are left out. */
  storage?: StorageClient;
}

const auditOf = (authz: RequestAuthz, request: FastifyRequest) => ({
  actorUserId: actorUserId(authz.actor)!,
  ipAddress: getClientIp(request),
  userAgent: getUserAgent(request),
});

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
    return { authz, repo: authz.repo, policy, workspaceId: authz.repo.workspaceId, visible: visibleTaskCondition(policy) };
  }

  /**
   * `_perm` for a page of tasks, from one load. With `only`, rows that
   * `authorize` refuses that action are left out, a second check behind the
   * query's own condition.
   */
  async function withPerm<T extends { id: string; rowVersion: number }>(authz: RequestAuthz, rows: T[], only?: "view") {
    const policy = await authz.load({ taskIds: rows.map((row) => row.id) });
    const shown = only ? rows.filter((row) => authorize(policy, { kind: "task", id: row.id }, only).allow) : rows;
    return shown.map((row) => ({
      ...row,
      _perm: toPerm(authz.allowedActions(policy, { kind: "task", id: row.id }), row.rowVersion),
    }));
  }

  /**
   * A page of one lane, by place and then id. The board and the lane route share
   * it, so a cursor the board hands out reads on from there.
   */
  async function laneOf(
    repo: RequestAuthz["repo"],
    conditions: (ReturnType<typeof and> | undefined)[],
    filters: { projectId?: string; assigneeId?: string; priority?: string; search?: string },
    page: { statusId: string; limit: number; cursor?: string },
  ) {
    const { projectId, assigneeId, priority, search } = filters;
    const keys = keyset({
      list: "tasks-lane",
      filters: { statusId: page.statusId, projectId, assigneeId, priority, search },
      sortBy: taskPlace,
      id: textId(tasks.id),
      direction: "asc",
      limit: page.limit,
      cursor: page.cursor,
    });
    const inLane = and(...conditions, eq(tasks.statusId, page.statusId));
    const [countRow] = await repo.select({ count: count() }).from(tasks).where(inLane);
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
        title: tasks.title,
        description: tasks.description,
        priority: tasks.priority,
        dueAt: tasks.dueAt,
        position: tasks.position,
        rowVersion: tasks.rowVersion,
        createdAt: tasks.createdAt,
        updatedAt: tasks.updatedAt,
        cursorKey: keys.key,
      })
      .from(tasks)
      .innerJoin(projects, eq(tasks.projectId, projects.id))
      .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
      .leftJoin(users, eq(tasks.assigneeId, users.id))
      .where(and(inLane, keys.after))
      .orderBy(...keys.orderBy)
      .limit(keys.fetch);
    const { items, nextCursor } = keys.page(rows, (row) => row.id);
    return { tasks: items, hasMore: nextCursor !== null, nextCursor, totalCount: countRow?.count ?? 0 };
  }

  /** Each card with `_perm` and what the caller sees of its videos, in as many queries for one card as for fifty. */
  async function boardCards<T extends { id: string; rowVersion: number }>(authz: RequestAuthz, policy: PolicyContext, rows: T[]) {
    const videos = rows.length
      ? await authz.repo
          .select({ id: deliverables.id, taskId: deliverables.taskId })
          .from(deliverables)
          .where(and(inArray(deliverables.taskId, rows.map((row) => row.id)), visibleDeliverableCondition(policy)))
      : [];
    const cut = videos.length
      ? await authz.repo
          .select({
            deliverableId: versions.deliverableId,
            versionNumber: versions.versionNumber,
            posterKey: versions.posterKey,
            reviewStatus: versions.reviewStatus,
            isClientVisible: versions.isClientVisible,
          })
          .from(versions)
          .where(and(inArray(versions.deliverableId, videos.map((video) => video.id)), isNull(versions.deletedAt)))
          .orderBy(desc(versions.createdAt), desc(versions.id))
      : [];
    const taskOf = new Map(videos.map((video) => [video.id, video.taskId!]));
    const newest = new Map<string, (typeof cut)[number]>();
    for (const version of cut) {
      const taskId = taskOf.get(version.deliverableId)!;
      if (!newest.has(taskId)) newest.set(taskId, version);
    }
    const summary = async (taskId: string) => {
      const version = newest.get(taskId);
      const key = derivedKeyOrNull(version?.posterKey, authz.repo.workspaceId);
      return {
        count: videos.filter((video) => video.taskId === taskId).length,
        latest: version
          ? {
              versionNumber: version.versionNumber,
              posterUrl: key && deps.storage ? await deps.storage.presignGetObject(key, getQuantizedPresignTtl()) : null,
              reviewStatus: version.reviewStatus,
              isClientVisible: version.isClientVisible,
            }
          : null,
      };
    };
    const cards = await withPerm(authz, rows);
    return Promise.all(cards.map(async (card) => ({ ...card, deliverables: await summary(card.id) })));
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

        const { cursor, limit, ...filters } = q;
        const keys = keyset({ list: "tasks", filters, sortBy: tasks.updatedAt, id: tasks.id, direction: "desc", limit, cursor });
        if (keys.after) conditions.push(keys.after);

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
            cursorKey: keys.key,
          })
          .from(tasks)
          .innerJoin(projects, eq(tasks.projectId, projects.id))
          .innerJoin(workflowStatuses, eq(tasks.statusId, workflowStatuses.id))
          .leftJoin(users, eq(tasks.assigneeId, users.id))
          .where(and(...conditions))
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);

        const { items, nextCursor } = keys.page(rows, (row) => row.id);
        return { tasks: await withPerm(authz, items, "view"), hasMore: nextCursor !== null, nextCursor };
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
        const { authz, repo, policy, workspaceId, visible } = await taskList(request, q.projectId);
        const statuses = await ensureWorkspaceWorkflowStatuses(repo);

        const baseFilters = buildTaskFilters(workspaceId, {
          projectId: q.projectId,
          assigneeId: q.assigneeId,
          priority: q.priority,
          search: q.search,
        });
        if (visible) baseFilters.push(visible);

        const columns = await Promise.all(
          statuses.map(async (status) => {
            const lane = await laneOf(repo, baseFilters, q, { statusId: status.id, limit: q.limitPerColumn });
            return [status.id, lane] as const;
          }),
        );
        const cards = await boardCards(authz, policy, columns.flatMap(([, lane]) => lane.tasks));
        const byId = new Map(cards.map((card) => [card.id, card]));
        return {
          statuses,
          columns: Object.fromEntries(
            columns.map(([id, lane]) => [id, { ...lane, tasks: lane.tasks.map((task) => byId.get(task.id)!) }]),
          ),
        };
      },
    );

    // The next cards of one lane, with the board's filters.
    app.get(
      "/api/v1/workspace/tasks/kanban/columns/:statusId",
      {
        schema: {
          params: z.object({ statusId: z.string().min(1) }),
          querystring: kanbanColumnQuerySchema,
        },
      },
      async (request) => {
        const q = request.query;
        const { authz, repo, policy, workspaceId, visible } = await taskList(request, q.projectId);
        const { statusId } = request.params;
        const [status] = await repo.select({ id: workflowStatuses.id }).from(workflowStatuses).where(eq(workflowStatuses.id, statusId)).limit(1);
        if (!status) throw new ApiHttpError(404, "STATUS_NOT_FOUND", "Workflow status not found in this workspace.");
        const conditions = [...buildTaskFilters(workspaceId, { ...q, statusId: undefined }), visible];
        const lane = await laneOf(repo, conditions, q, { statusId, limit: q.limit, cursor: q.cursor });
        return { ...lane, tasks: await boardCards(authz, policy, lane.tasks) };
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
        const audit = { actorUserId: userId, ipAddress: getClientIp(request), userAgent: getUserAgent(request) };
        const created = await repo.transaction(async (tx) => {
          const [row] = await tx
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

          await tx.insert(auditLogs).values({
            id: generateId(),
            workspaceId: workspaceId,
            ...audit,
            action: "task.created",
            targetType: "task",
            targetId: taskId,
            metadata: {
              projectId: project.id,
              statusId: targetStatus.id,
            },
          });

          await announceAssignee(tx, row!, audit);
          return row;
        });

        return reply.status(201).send({ task: toTaskWire(created!) });
      },
    );

    // The team's notes on a task (HUB-PLAN §2.5): for whoever of the staff sees the task.
    const taskParams = z.object({ taskId: z.string().min(1) });
    const commentViews = async (authz: RequestAuthz, commentIds: string[]) => {
      const [policy, data] = await Promise.all([authz.load({ commentIds }), loadViewData(authz.repo, { commentIds })]);
      return commentIds.flatMap((id) => toStaffView.comment(policy, data, id) ?? []);
    };

    app.get(
      "/api/v1/workspace/tasks/:taskId/comments",
      { schema: { params: taskParams, querystring: commentPageQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { taskId } = request.params;
        await authz.authorize({ kind: "task", id: taskId }, "view");
        const keys = keyset({
          list: "task-comments",
          filters: { taskId },
          sortBy: comments.createdAt,
          id: comments.id,
          direction: "asc",
          ...request.query,
        });
        const rows = await authz.repo
          .select({ id: comments.id, cursorKey: keys.key })
          .from(comments)
          .where(and(eq(comments.taskId, taskId), isNull(comments.deletedAt), keys.after))
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.id);
        return { comments: await commentViews(authz, items.map((row) => row.id)), nextCursor };
      },
    );

    app.get(
      "/api/v1/workspace/tasks/:taskId/mention-candidates",
      { schema: { params: taskParams, querystring: mentionCandidatesQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const ref = { kind: "task", id: request.params.taskId } as const;
        await authz.authorize(ref, "comment_internal");
        return mentionCandidates(authz.repo, authz.actor as MentionAuthor, ref, request.query);
      },
    );

    app.post(
      "/api/v1/workspace/tasks/:taskId/comments",
      { schema: { params: taskParams, body: createTaskCommentSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { taskId } = request.params;
        await authz.authorize({ kind: "task", id: taskId }, "comment_internal");
        const { mentions, ...text } = request.body;
        const { comment } = await createComment(authz.repo, {
          subject: { kind: "task", id: taskId },
          author: { kind: "staff", userId: actorUserId(authz.actor)!, mayChooseAudience: false },
          ...text,
          mentions: mentionsBy(authz, mentions),
        });
        const [view] = await commentViews(authz, [comment.id]);
        return reply.status(201).send({ comment: view });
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

        // Under the task's lock: a status change is a state command (§4.3, §6.6; never accrues, D6),
        // and the assignee sent back is judged against who holds the task now.
        const { task: updated } = await taskCommands.transition(repo, {
          taskId: existing.task.id,
          toStatusId: request.body.statusId,
          expectedRowVersion: request.body.expectedRowVersion ?? 0,
          position: request.body.position,
          reason: request.body.reason,
          edits,
          guard: (task) => {
            stillUpdates(authz, policy, task);
            if (request.body.assigneeId !== undefined && request.body.assigneeId !== task.assigneeId) {
              authz.assert(policy, ref, "assign");
            }
          },
          actor: actorOn(authz, policy.tasks.get(ref.id)),
          workspaceStatus: policy.workspace.status,
          audit: { ...auditOf(authz, request), action: "task.updated" },
          auditSameStatus: true,
        });
        return { task: toTaskWire(updated!) };
      },
    );

    /**
     * Throws unless the caller may still change the task as it is under its lock: one
     * who holds it only as its assignee loses it with the assignment.
     */
    const stillUpdates = (authz: RequestAuthz, policy: PolicyContext, task: { id: string; assigneeId: string | null }) => {
      const facts = policy.tasks.get(task.id)!;
      const mine = task.assigneeId === actorUserId(authz.actor);
      authz.assert(
        {
          ...policy,
          tasks: new Map(policy.tasks).set(task.id, { ...facts, assigneeId: task.assigneeId }),
          assignedTaskIds: mine ? policy.assignedTaskIds : new Set([...policy.assignedTaskIds].filter((id) => id !== task.id)),
        },
        { kind: "task", id: task.id },
        "update",
      );
    };

    const actorOn = (authz: RequestAuthz, facts: ReturnType<PolicyContext["tasks"]["get"]>) => (task: { assigneeId: string | null }) =>
      domainActorFor(authz.actor, { task: facts && { ...facts, assigneeId: task.assigneeId } })!;

    app.post(
      "/api/v1/workspace/tasks/:taskId/transition",
      {
        schema: {
          params: z.object({ taskId: z.string().min(1) }),
          body: transitionTaskSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const ref = { kind: "task", id: request.params.taskId } as const;
        const policy = await authz.authorize(ref, "update");
        const { toStatusId, expectedRowVersion, reason, beforeId = null, afterId = null } = request.body;
        const named = request.body.beforeId !== undefined || request.body.afterId !== undefined;

        const { task } = await taskCommands.transition(authz.repo, {
          taskId: request.params.taskId,
          toStatusId,
          expectedRowVersion,
          reason,
          ...(named ? { between: { beforeId, afterId } } : { position: Number.MAX_SAFE_INTEGER }),
          guard: (task) => stillUpdates(authz, policy, task),
          visible: visibleTaskCondition(policy),
          actor: actorOn(authz, policy.tasks.get(ref.id)),
          workspaceStatus: policy.workspace.status,
          audit: auditOf(authz, request),
        });
        return { task: toTaskWire(task) };
      },
    );

    app.post(
      "/api/v1/workspace/tasks/:taskId/reorder",
      {
        schema: {
          params: z.object({ taskId: z.string().min(1) }),
          body: reorderTaskSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const ref = { kind: "task", id: request.params.taskId } as const;
        const policy = await authz.authorize(ref, "update");
        const task = await taskCommands.reorder(authz.repo, {
          taskId: request.params.taskId,
          ...request.body,
          guard: (task) => stillUpdates(authz, policy, task),
          visible: visibleTaskCondition(policy),
          workspaceStatus: policy.workspace.status,
        });
        return { task: toTaskWire(task) };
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
          guard: (task) => stillUpdates(authz, policy, task),
          actor: actorOn(authz, policy.tasks.get(ref.id)),
          workspaceStatus: policy.workspace.status,
          audit: auditOf(authz, request),
        });

        return { task: toTaskWire(updated!) };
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
