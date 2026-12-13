import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  asc,
  auditLogs,
  customFieldDefinitions,
  eq,
  generateId,
  workflowStatuses,
  createRepository,
  type Database,
} from "@repo/db";
import {
  canManageProjectsAndWorkflow,
  createCustomFieldDefinitionSchema,
  createWorkflowStatusSchema,
  INTERNAL_TENANT_ROLES,
  updateWorkflowStatusSchema,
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

export interface WorkflowRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createWorkflowRoutes(deps: WorkflowRoutesDeps): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get("/api/v1/workspace/workflow-statuses", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can customize workflow statuses.",
          );
        }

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
            workspaceId: ctx.workspaceId,
            label: request.body.label,
            systemCategory: request.body.systemCategory,
            color: request.body.color,
            position: nextPosition,
            isDefault: request.body.isDefault ?? false,
          })
          .returning();

        await repo.insert(auditLogs).values({
          id: generateId(),
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can update workflow statuses.",
          );
        }

        const [existing] = await repo
          .select()
          .from(workflowStatuses)
          .where(
            and(
              eq(workflowStatuses.id, request.params.statusId),
              eq(workflowStatuses.workspaceId, ctx.workspaceId),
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
              eq(workflowStatuses.workspaceId, ctx.workspaceId),
            ),
          )
          .returning();

        return { status: updated };
      },
    );

    app.get("/api/v1/workspace/custom-fields", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

      const fields = await repo
        .select()
        .from(customFieldDefinitions)
        .where(eq(customFieldDefinitions.workspaceId, ctx.workspaceId))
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        const repo = repository.scoped(ctx);
        requireActiveWritableWorkspace(ctx);

        if (!canManageProjectsAndWorkflow(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only agency owners or project managers can define custom fields.",
          );
        }

        const [created] = await repo
          .insert(customFieldDefinitions)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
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
