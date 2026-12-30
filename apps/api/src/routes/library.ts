import type { AppAuth } from "@repo/auth";
import { librarySize, type StorageClient } from "@repo/storage";
import {
  and,
  desc,
  eq,
  generateId,
  workspaceResources,
  type Database,
} from "@repo/db";
import {
  createResourceSchema,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireWorkspaceAuthz } from "../middleware/authz.js";

export interface LibraryRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient;
}

export function createLibraryRoutes(deps: LibraryRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/library", async (request) => {
      const { repo, workspaceId, _perm } = await requireWorkspaceAuthz(deps, request, "view_studio");

      const rows = await repo
        .select()
        .from(workspaceResources)
        .where(eq(workspaceResources.workspaceId, workspaceId))
        .orderBy(desc(workspaceResources.createdAt));

      return { resources: rows, _perm };
    });

    app.post(
      "/api/v1/workspace/library",
      {
        schema: {
          body: createResourceSchema,
        },
      },
      async (request, reply) => {
        const { repo, workspaceId, userId } = await requireWorkspaceAuthz(deps, request, "manage_library");
        
        const { url } = request.body;
        // The declared `sizeBytes` is accepted and ignored: the server measures.
        const sizeBytes = deps.storage ? await librarySize(deps.storage, workspaceId, url) : 0;

        const [created] = await repo
          .insert(workspaceResources)
          .values({
            id: generateId(),
            workspaceId,
            title: request.body.title,
            category: request.body.category,
            kind: request.body.kind,
            fileName: request.body.fileName,
            url: request.body.url,
            sizeBytes,
            uploadedByUserId: userId,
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
        const { repo, workspaceId } = await requireWorkspaceAuthz(deps, request, "manage_library");
        
        const [deleted] = await repo
          .delete(workspaceResources)
          .where(
            and(
              eq(workspaceResources.id, request.params.resourceId),
              eq(workspaceResources.workspaceId, workspaceId),
            ),
          )
          .returning({ id: workspaceResources.id });
        if (!deleted) {
          throw new ApiHttpError(404, "RESOURCE_NOT_FOUND", "Resource not found.");
        }
        return { ok: true };
      },
    );
  };
}
