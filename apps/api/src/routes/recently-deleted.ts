/**
 * Recently deleted (HUB-PLAN §5): what can still be brought back, and bringing it.
 * A list holds the rows the caller may `restore`, and no others.
 */
import { actorUserId, type DeletedKind, type PolicyContext } from "@repo/authz";
import {
  and,
  deliverables,
  eq,
  inArray,
  isNotNull,
  isNull,
  projectContainers,
  projectFiles,
  projects,
  rawFolders,
  users,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { containers } from "../commands/containers.js";
import { restoreDeliverable, restoreVersion } from "../commands/deliverables.js";
import { raw } from "../commands/raw.js";
import { restoreProject } from "../commands/restore-project.js";
import type { AuditSource } from "../commands/support.js";
import { ApiHttpError } from "../lib/errors.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { requireRequestAuthz, requireWorkspaceAuthz, type AuthzDeps, type RequestAuthz } from "../middleware/authz.js";

const id = z.string().min(1);
const notFound = () => new ApiHttpError(404, "NOT_FOUND", "Not found.");

interface Item {
  readonly kind: DeletedKind;
  readonly id: string;
  readonly name: string;
  readonly deletedAt: Date | null;
  readonly purgeAfter: Date | null;
  readonly deletedById: string | null;
}

/** Newest first, each with whoever deleted it; only what the caller may restore. */
async function answer(repo: ScopedRepository, authz: RequestAuthz, items: readonly Item[]) {
  const ref = (item: Item) => `${item.kind}:${item.id}`;
  const policy: PolicyContext = await authz.load({ deletedIds: items.map(ref) });
  // A read-only workspace still shows what it holds; only the restoring waits.
  const mine = items.filter((item) => {
    const { actions, denied } = authz.allowedActions(policy, { kind: "deleted_item", id: ref(item) });
    return actions.includes("restore") || denied?.restore === "read_only";
  });
  const byIds = [...new Set(mine.flatMap((item) => item.deletedById ?? []))];
  const people =
    byIds.length > 0
      ? await repo
          .select({ id: users.id, name: users.name })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(inArray(workspaceMembers.userId, byIds))
      : [];
  const named = new Map(people.map((person) => [person.id, person]));
  return {
    items: mine
      .sort((a, b) => b.deletedAt!.getTime() - a.deletedAt!.getTime() || a.id.localeCompare(b.id))
      .map(({ deletedById, ...item }) => ({ ...item, deletedBy: (deletedById && named.get(deletedById)) || null })),
  };
}

/** The deleted rows of one project that are items of their own, with what can come back. */
async function deletedOfProject(repo: ScopedRepository, projectId: string): Promise<Item[]> {
  const columns = (table: typeof deliverables | typeof projectFiles | typeof rawFolders) => ({
    id: table.id,
    name: table.name,
    deletedAt: table.deletedAt,
    purgeAfter: table.purgeAfter,
    deletedById: table.deletedById,
  });
  const [videos, cuts, files, folders] = await Promise.all([
    repo.select(columns(deliverables)).from(deliverables).where(and(eq(deliverables.projectId, projectId), isNotNull(deliverables.deletedAt))),
    repo
      .select({
        id: versions.id,
        name: deliverables.name,
        number: versions.versionNumber,
        deletedAt: versions.deletedAt,
        purgeAfter: versions.purgeAfter,
        deletedById: versions.deletedById,
      })
      .from(versions)
      .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
      // Not the versions of a deleted video: they come back with it.
      .where(and(eq(deliverables.projectId, projectId), isNull(deliverables.deletedAt), isNotNull(versions.deletedAt))),
    repo
      .select(columns(projectFiles))
      .from(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), isNotNull(projectFiles.deletedAt), isNull(projectFiles.rawFolderId))),
    repo
      .select(columns(rawFolders))
      .from(rawFolders)
      .where(and(eq(rawFolders.projectId, projectId), isNotNull(rawFolders.deletedAt), isNull(rawFolders.parentId))),
  ]);
  const of = (kind: DeletedKind, rows: Omit<Item, "kind">[]) => rows.map((row) => ({ kind, ...row }));
  return [
    ...of("deliverable", videos),
    ...of("version", cuts.map(({ number, ...row }) => ({ ...row, name: `${row.name} v${number}` }))),
    ...of("project_file", files),
    ...of("raw_folder", folders),
  ];
}

const auditOf = (authz: RequestAuthz, request: FastifyRequest): AuditSource => ({
  actorUserId: actorUserId(authz.actor),
  ipAddress: getClientIp(request),
  userAgent: getUserAgent(request),
});

export function createRecentlyDeletedRoutes(deps: AuthzDeps): FastifyPluginAsyncZod {
  return async (app) => {
    /** Throws unless the caller may restore it; a raw item must be of the project in the path. */
    const restoring = async (request: FastifyRequest, kind: DeletedKind, itemId: string, projectId?: string) => {
      const authz = await requireRequestAuthz(deps, request);
      const ref = { kind: "deleted_item", id: `${kind}:${itemId}` } as const;
      const policy = await authz.load({ deletedIds: [ref.id] });
      authz.assert(policy, ref, "restore");
      if (projectId !== undefined && policy.deleted.get(ref.id)!.projectId !== projectId) throw notFound();
      return { repo: authz.repo, audit: auditOf(authz, request) };
    };

    app.get("/api/v1/workspace/projects/:projectId/deleted", { schema: { params: z.object({ projectId: id }) } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { projectId } = request.params;
      await authz.authorize({ kind: "project", id: projectId }, "view");
      // The team's list: a client sees their project, and nothing that was removed from it.
      if (authz.actor.kind !== "member") throw notFound();
      return answer(authz.repo, authz, await deletedOfProject(authz.repo, projectId));
    });

    // What no project list can show: deleted projects, and deleted folders above them.
    app.get("/api/v1/workspace/deleted", async (request) => {
      // Reading it is no write: a read-only workspace keeps the list.
      const { repo, role } = await requireWorkspaceAuthz(deps, request, "view_studio");
      if (role !== "agency_owner" && role !== "project_manager") throw new ApiHttpError(403, "FORBIDDEN", "You do not have permission to perform this action.");
      const authz = await requireRequestAuthz(deps, request);
      const rows = await Promise.all(
        ([["project", projects], ["project_container", projectContainers]] as const).map(async ([kind, table]) =>
          (
            await repo
              .select({ id: table.id, name: table.name, deletedAt: table.deletedAt, purgeAfter: table.purgeAfter, deletedById: table.deletedById })
              .from(table)
              .where(isNotNull(table.deletedAt))
          ).map((row) => ({ kind, ...row })),
        ),
      );
      return answer(repo, authz, rows.flat());
    });

    app.post("/api/v1/workspace/videos/assets/:assetId/restore", { schema: { params: z.object({ assetId: id }) } }, async (request) => {
      const { assetId } = request.params;
      const { repo, audit } = await restoring(request, "deliverable", assetId);
      await restoreDeliverable(repo, { deliverableId: assetId, notFound, audit });
      return { restored: true, assetId };
    });

    app.post("/api/v1/workspace/videos/versions/:versionId/restore", { schema: { params: z.object({ versionId: id }) } }, async (request) => {
      const { versionId } = request.params;
      const { repo, audit } = await restoring(request, "version", versionId);
      await restoreVersion(repo, { versionId, audit });
      return { restored: true, versionId };
    });

    app.post(
      "/api/v1/workspace/projects/:projectId/raw/files/:fileId/restore",
      { schema: { params: z.object({ projectId: id, fileId: id }) } },
      async (request) => {
        const { projectId, fileId } = request.params;
        const { repo, audit } = await restoring(request, "project_file", fileId, projectId);
        return raw.restoreFile(repo, { projectId, fileId, audit });
      },
    );

    app.post(
      "/api/v1/workspace/projects/:projectId/raw/folders/:folderId/restore",
      { schema: { params: z.object({ projectId: id, folderId: id }) } },
      async (request) => {
        const { projectId, folderId } = request.params;
        const { repo, audit } = await restoring(request, "raw_folder", folderId, projectId);
        return raw.restoreFolder(repo, { projectId, folderId, audit });
      },
    );

    app.post(
      "/api/v1/workspace/hierarchy/containers/:containerId/restore",
      { schema: { params: z.object({ containerId: id }) } },
      async (request) => {
        const { containerId } = request.params;
        const { repo, audit } = await restoring(request, "project_container", containerId);
        return containers.restore(repo, { containerId, audit });
      },
    );

    app.post("/api/v1/workspace/projects/:projectId/restore", { schema: { params: z.object({ projectId: id }) } }, async (request) => {
      const { projectId } = request.params;
      const { repo, audit } = await restoring(request, "project", projectId);
      await restoreProject(repo, { projectId, audit });
      return { restored: true, projectId };
    });
  };
}
