import type { AppAuth } from "@repo/auth";
import { and, eq, isNull, keyset, projectFiles, users, type Database } from "@repo/db";
import { pageQuerySchema } from "@repo/shared";
import { isWorkspaceObjectKey, type StorageClient } from "@repo/storage";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface ProjectFileRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  storage?: StorageClient | undefined;
}

/** A download link lives ten minutes: long enough to start a large download, short enough to stay private. */
export const PROJECT_FILE_URL_TTL_SECONDS = 600;

/**
 * Project files are non-reviewable (ARCHITECTURE §1): staff only, via `view_project_files`. A client
 * or guest never sees them, so the answer never carries a storage key and never reaches a projection.
 */
export function createProjectFileRoutes(deps: ProjectFileRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/api/v1/workspace/projects/:projectId/files",
      { schema: { params: z.object({ projectId: z.string().min(1) }), querystring: pageQuerySchema.extend({ taskId: z.string().min(1).optional() }) } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        await authz.authorize({ kind: "project", id: request.params.projectId }, "view_project_files");

        const { taskId } = request.query;
        const keys = keyset({
          list: "project-files",
          filters: { projectId: request.params.projectId, taskId },
          sortBy: projectFiles.createdAt,
          id: projectFiles.id,
          direction: "desc",
          ...request.query,
        });
        // One query, whatever the number of files (the uploader's name is joined, not looked up).
        const rows = await repo
          .select({
            id: projectFiles.id,
            name: projectFiles.name,
            kind: projectFiles.kind,
            mimeType: projectFiles.mimeType,
            sizeBytes: projectFiles.sizeBytes,
            taskId: projectFiles.taskId,
            uploadedById: projectFiles.uploadedBy,
            uploadedByName: users.name,
            createdAt: projectFiles.createdAt,
            cursorKey: keys.key,
          })
          .from(projectFiles)
          .leftJoin(users, eq(users.id, projectFiles.uploadedBy))
          .where(
            and(
              eq(projectFiles.projectId, request.params.projectId),
              taskId ? eq(projectFiles.taskId, taskId) : undefined,
              isNull(projectFiles.deletedAt),
              keys.after,
            ),
          )
          .orderBy(...keys.orderBy)
          .limit(keys.fetch);
        const { items, nextCursor } = keys.page(rows, (row) => row.id);

        return { files: items, nextCursor };
      },
    );

    app.get(
      "/api/v1/workspace/projects/:projectId/files/:fileId/download",
      {
        schema: {
          params: z.object({ projectId: z.string().min(1), fileId: z.string().min(1) }),
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        await authz.authorize({ kind: "project", id: request.params.projectId }, "view_project_files");
        if (!deps.storage) {
          throw new ApiHttpError(503, "STORAGE_UNAVAILABLE", "Object storage client is not configured.");
        }

        const [file] = await repo
          .select()
          .from(projectFiles)
          .where(
            and(
              eq(projectFiles.id, request.params.fileId),
              eq(projectFiles.projectId, request.params.projectId),
              isNull(projectFiles.deletedAt),
            ),
          )
          .limit(1);
        if (!file) throw new ApiHttpError(404, "NOT_FOUND", "Not found.");
        // A stored key is data: never sign one that leaves this workspace.
        if (!isWorkspaceObjectKey(file.objectKey, repo.workspaceId)) {
          throw new ApiHttpError(404, "MEDIA_UNAVAILABLE", "Media is not available.");
        }

        // The storage client turns the name into `Content-Disposition` with `filename*` (RFC 8187).
        const url = await deps.storage.presignGetObject(file.objectKey, PROJECT_FILE_URL_TTL_SECONDS, file.name);
        return { id: file.id, fileName: file.name, url, expiresInSeconds: PROJECT_FILE_URL_TTL_SECONDS };
      },
    );
  };
}
