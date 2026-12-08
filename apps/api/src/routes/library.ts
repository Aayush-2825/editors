import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  desc,
  eq,
  generateId,
  workspaceResources,
  type Database,
} from "@repo/db";
import {
  canManageLibrary,
  createResourceSchema,
  INTERNAL_TENANT_ROLES,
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

export interface LibraryRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const LIBRARY_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createLibraryRoutes(deps: LibraryRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/library", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      requireWorkspaceMember(ctx, LIBRARY_ROLES);

      const rows = await deps.db
        .select()
        .from(workspaceResources)
        .where(eq(workspaceResources.workspaceId, ctx.workspaceId))
        .orderBy(desc(workspaceResources.createdAt));

      return { resources: rows };
    });

    app.post(
      "/api/v1/workspace/library",
      {
        schema: {
          body: createResourceSchema,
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
        requireActiveWritableWorkspace(ctx, LIBRARY_ROLES);
        if (!canManageLibrary(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can add library resources.",
          );
        }

        const [created] = await deps.db
          .insert(workspaceResources)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            title: request.body.title,
            category: request.body.category,
            kind: request.body.kind,
            fileName: request.body.fileName,
            url: request.body.url,
            sizeBytes: request.body.sizeBytes,
            uploadedByUserId: actor.userId,
          })
          .returning();

        return reply.status(201).send({ resource: created });
      },
    );

    app.delete(
      "/api/v1/workspace/library/:resourceId",
      {
        schema: {
          params: z.object({ resourceId: z.string().min(1) }),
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
        requireActiveWritableWorkspace(ctx, LIBRARY_ROLES);
        if (!canManageLibrary(ctx.role, ctx.isPlatformAdmin)) {
          throw new ApiHttpError(
            403,
            "FORBIDDEN",
            "Only owners and project managers can delete library resources.",
          );
        }

        await deps.db
          .delete(workspaceResources)
          .where(
            and(
              eq(workspaceResources.id, request.params.resourceId),
              eq(workspaceResources.workspaceId, ctx.workspaceId),
            ),
          );
        return { ok: true };
      },
    );
  };
}
