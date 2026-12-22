/**
 * Section 1 of a project (FOLDERS-V2-AND-HIERARCHY-PLAN §7.5, §11): its videos
 * with the status, editor and due date of their tasks, planned ones included.
 * Staff only, and no response has an email. `GET …/videos` is an older contract
 * and lists a video from its first version on.
 */
import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, toPerm, visibleDeliverableCondition } from "@repo/authz";
import {
  and,
  clients,
  deliverableName,
  deliverables,
  eq,
  inArray,
  isNull,
  keyset,
  not,
  projects,
  startOf,
  tasks,
  users,
  versions,
  videoStatus,
  workflowStatuses,
  type Database,
} from "@repo/db";
import {
  DEFAULT_WORKFLOW_STATUSES,
  EDITED_DESCRIPTION_LENGTH,
  editedListQuerySchema,
  planVideoSchema,
  RESTRICTED_EDITOR_CATEGORIES,
  type EditedItem,
  type EditedStatus,
} from "@repo/shared";
import { getQuantizedPresignTtl, type StorageClient } from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { planVideo } from "../commands/plan-video.js";
import { derivedKeyOrNull } from "../lib/derived-keys.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { idempotently } from "../lib/idempotency.js";
import { durationMsOf } from "../lib/media-wire.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz } from "../middleware/authz.js";
import type { NotificationService } from "../services/notifications.js";
import { notifyTaskAssigned } from "../services/task-assigned.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";

export interface EditedRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
  notificationService?: NotificationService;
}

const params = z.object({ projectId: z.string().min(1) });
const reviewLabels = new Map<EditedStatus, string>([
  ...DEFAULT_WORKFLOW_STATUSES.map((status) => [status.systemCategory, status.label] as const),
  ["ready_to_send", "Ready to send"],
]);

export function createEditedRoutes(deps: EditedRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/api/v1/workspace/projects/:projectId/edited",
      { schema: { params, querystring: editedListQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const { projectId } = request.params;
        const policy = await authz.load({ projectIds: [projectId] });
        // Staff first: a client may view the project too, and must not learn which exist.
        authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "view_studio");
        authz.assert(policy, { kind: "project", id: projectId }, "view");

        const { status, group, sort, cursor, limit } = request.query;
        const assigneeId = request.query.assigneeId === "me" ? actorUserId(authz.actor)! : request.query.assigneeId;
        const keys = keyset({
          list: "edited",
          filters: { projectId, status, assigneeId, group, sort },
          sortBy: sort === "name_asc" ? deliverableName : deliverables.updatedAt,
          id: deliverables.id,
          direction: sort === "name_asc" ? "asc" : "desc",
          limit,
          cursor,
        });
        const rows = await repo
          .select({
            deliverableId: deliverables.id,
            name: deliverables.name,
            description: startOf(tasks.description, EDITED_DESCRIPTION_LENGTH),
            group: deliverables.folderName,
            currentVersionId: deliverables.currentVersionId,
            status: videoStatus,
            taskLabel: workflowStatuses.label,
            editorName: users.name,
            clientName: clients.name,
            dueAt: tasks.dueAt,
            taskId: deliverables.taskId,
            rowVersion: deliverables.rowVersion,
            cursorKey: keys.key,
          })
          .from(deliverables)
          .innerJoin(projects, eq(projects.id, deliverables.projectId))
          .leftJoin(clients, eq(clients.id, projects.clientId))
          .leftJoin(tasks, eq(tasks.id, deliverables.taskId))
          .leftJoin(workflowStatuses, eq(workflowStatuses.id, tasks.statusId))
          .leftJoin(users, eq(users.id, tasks.assigneeId))
          .where(
            and(
              eq(deliverables.projectId, projectId),
              isNull(deliverables.deletedAt),
              // Archived videos stay in `GET …/videos?archived=true`.
              eq(deliverables.isArchived, false),
              visibleDeliverableCondition(policy),
              status === undefined ? undefined : eq(videoStatus, status),
              assigneeId === undefined
                ? undefined
                : assigneeId === "none"
                  ? isNull(tasks.assigneeId)
                  : eq(tasks.assigneeId, assigneeId),
              group === undefined ? undefined : eq(deliverables.folderName, group),
              keys.after,
            ),
          )
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.deliverableId);
        const deliverableIds = items.map((row) => row.deliverableId);

        const live = await repo
          .select({
            id: versions.id,
            deliverableId: versions.deliverableId,
            versionNumber: versions.versionNumber,
            posterKey: versions.posterKey,
            durationFrames: versions.durationFrames,
            fpsNum: versions.fpsNum,
            fpsDen: versions.fpsDen,
          })
          .from(versions)
          .where(
            and(
              inArray(versions.deliverableId, deliverableIds),
              isNull(versions.deletedAt),
              not(eq(versions.processingStatus, "trashed")),
            ),
          )
          .orderBy(versions.versionNumber);
        const currentOf = new Map(items.map((row) => [row.deliverableId, row.currentVersionId]));
        const shown = new Map<string, (typeof live)[number]>();
        for (const version of live) {
          const { deliverableId } = version;
          if (shown.get(deliverableId)?.id !== currentOf.get(deliverableId)) shown.set(deliverableId, version);
        }

        const perms = await authz.load({ deliverableIds });
        const { storage } = deps;
        const posterUrl = async (posterKey: string | null | undefined) => {
          const key = derivedKeyOrNull(posterKey, repo.workspaceId);
          return key && storage ? storage.presignGetObject(key, getQuantizedPresignTtl()) : null;
        };
        return {
          items: await Promise.all(
            items
              .filter((row) => authorize(perms, { kind: "deliverable", id: row.deliverableId }, "view").allow)
              .map(async (row): Promise<EditedItem> => {
                const taskLabel = row.status === "ready_to_send" ? null : row.taskLabel;
                const version = shown.get(row.deliverableId);
                return {
                  deliverableId: row.deliverableId,
                  name: row.name,
                  description: row.description,
                  group: row.group,
                  posterUrl: await posterUrl(version?.posterKey),
                  durationMs: version ? durationMsOf(version) : null,
                  versionId: version?.id ?? null,
                  versionNumber: version?.versionNumber ?? null,
                  status: {
                    source: taskLabel === null ? "review" : "task",
                    key: row.status,
                    label: taskLabel ?? reviewLabels.get(row.status)!,
                  },
                  editor: row.editorName === null ? null : { name: row.editorName },
                  client: row.clientName === null ? null : { name: row.clientName },
                  dueAt: row.dueAt,
                  taskId: row.taskId,
                  _perm: toPerm(authz.allowedActions(perms, { kind: "deliverable", id: row.deliverableId }), row.rowVersion),
                };
              }),
          ),
          nextCursor,
        };
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/videos/plan",
      { schema: { params, body: planVideoSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const { projectId } = request.params;
        const { body: video } = request;
        const ref = { kind: "project", id: projectId } as const;
        const policy = await authz.authorize(ref, "create_task");
        // An assignee gains access to the task and its video, so naming one is a grant.
        if (video.assigneeId) authz.assert(policy, ref, "assign");

        const statuses = await ensureWorkspaceWorkflowStatuses(repo);
        const status = statuses.find((row) => row.isDefault) ?? statuses[0];
        if (!status) throw new ApiHttpError(404, "STATUS_NOT_FOUND", "Workflow status not found in this workspace.");
        if (RESTRICTED_EDITOR_CATEGORIES.includes(status.systemCategory)) authz.assert(policy, ref, "create_closed_task");

        const userId = actorUserId(authz.actor)!;
        return idempotently(repo, request, reply, userId, async (complete) => {
          const audit = { actorUserId: userId, ipAddress: getClientIp(request), userAgent: getUserAgent(request) };
          const planned = await planVideo(repo, { projectId, statusId: status.id, video, audit }, complete);
          await notifyTaskAssigned(
            deps.notificationService,
            repo,
            { id: planned.taskId, projectId, title: video.name, description: video.description, assigneeId: video.assigneeId },
            userId,
          );
          return planned;
        });
      },
    );
  };
}
