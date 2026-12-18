import type { AppAuth } from "@repo/auth";
import { actorUserId } from "@repo/authz";
import {
  and,
  asc,
  auditLogs,
  customFieldDefinitions,
  eq,
  generateId,
  workflowStatuses,
  type Database,
} from "@repo/db";
import {
  createCustomFieldDefinitionSchema,
  createWorkflowStatusSchema,
  updateWorkflowStatusSchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz } from "../middleware/authz.js";
import { ensureWorkspaceWorkflowStatuses } from "../services/workflow-service.js";

export interface WorkflowRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

export function createWorkflowRoutes(deps: WorkflowRoutesDeps): FastifyPluginAsyncZod {
  /** Owners and PMs shape the workflow; all staff read it (§5.6). */
  async function authorized(request: FastifyRequest, action: "view_studio" | "manage_projects") {
    const authz = await requireRequestAuthz(deps, request);
    await authz.authorize({ kind: "workspace", id: authz.repo.workspaceId }, action);
    return { repo: authz.repo, workspaceId: authz.repo.workspaceId, userId: actorUserId(authz.actor) };
  }

  return async (app) => {
    app.get("/api/v1/workspace/workflow-statuses", async (request) => {
      const { repo } = await authorized(request, "view_studio");

      const statuses = await ensureWorkspaceWorkflowStatuses(repo);
      return { statuses };
    });

    app.post(
      "/api/v1/workspace/workflow-statuses",
      {
        schema: {
          body: createWorkflowStatusSchema,
        },
      },
      async (request, reply) => {
        const { repo, workspaceId, userId } = await authorized(request, "manage_projects");

        const existing = await ensureWorkspaceWorkflowStatuses(repo);
        const nextPosition =
          request.body.position ??
          (existing.length > 0
            ? Math.max(...existing.map((s) => s.position)) + 1
            : 0);

        const id = generateId();
        const [created] = await repo
          .insert(workflowStatuses)
          .values({
            id,
            workspaceId: workspaceId,
            label: request.body.label,
            systemCategory: request.body.systemCategory,
            color: request.body.color,
            position: nextPosition,
            isDefault: request.body.isDefault ?? false,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: workspaceId,
          actorUserId: userId,
          action: "workflow_status.created",
          targetType: "workflow_status",
          targetId: id,
          ipAddress: getClientIp(request),
          userAgent: getUserAgent(request),
          metadata: {
            label: request.body.label,
            systemCategory: request.body.systemCategory,
          },
        });

        return reply.status(201).send({ status: created });
      },
    );

    app.patch(
      "/api/v1/workspace/workflow-statuses/:statusId",
      {
        schema: {
          params: z.object({ statusId: z.string().min(1) }),
          body: updateWorkflowStatusSchema,
        },
      },
      async (request) => {
        const { repo, workspaceId } = await authorized(request, "manage_projects");

        const [existing] = await repo
          .select()
          .from(workflowStatuses)
          .where(
            and(
              eq(workflowStatuses.id, request.params.statusId),
              eq(workflowStatuses.workspaceId, workspaceId),
            ),
          )
          .limit(1);

        if (!existing) {
          throw new ApiHttpError(404, "STATUS_NOT_FOUND", "Workflow status not found.");
        }

        const [updated] = await repo
          .update(workflowStatuses)
          .set({
            label: request.body.label ?? existing.label,
            color: request.body.color ?? existing.color,
            position: request.body.position ?? existing.position,
            isDefault: request.body.isDefault ?? existing.isDefault,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(workflowStatuses.id, existing.id),
              eq(workflowStatuses.workspaceId, workspaceId),
            ),
          )
          .returning();

        return { status: updated };
      },
    );

    app.get("/api/v1/workspace/custom-fields", async (request) => {
      const { repo, workspaceId } = await authorized(request, "view_studio");

      const fields = await repo
        .select()
        .from(customFieldDefinitions)
        .where(eq(customFieldDefinitions.workspaceId, workspaceId))
        .orderBy(asc(customFieldDefinitions.createdAt));

      return { fields };
    });

    app.post(
      "/api/v1/workspace/custom-fields",
      {
        schema: {
          body: createCustomFieldDefinitionSchema,
        },
      },
      async (request, reply) => {
        const { repo, workspaceId } = await authorized(request, "manage_projects");

        const [created] = await repo
          .insert(customFieldDefinitions)
          .values({
            id: generateId(),
            workspaceId: workspaceId,
            name: request.body.name,
            key: request.body.key,
            fieldType: request.body.fieldType,
            options: request.body.options ?? [],
            isRequired: request.body.isRequired,
          })
          .returning();

        return reply.status(201).send({ field: created });
      },
    );
  };
}
