/**
 * Recently deleted (HUB-PLAN §5): what can still be brought back, and bringing it.
 * A list holds the rows the caller may `restore`, and no others.
 */
import { actorUserId, type DeletedKind, type PolicyContext } from "@repo/authz";
import {
  and,
  deliverables,
  eq,
  gt,
  inArray,
  isNull,
  keyset,
  projectContainers,
  projectFiles,
  projects,
  rawFolders,
  textId,
  users,
  versions,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import { pageQuerySchema } from "@repo/shared";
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
import { requireRequestAuthz, type AuthzDeps, type RequestAuthz } from "../middleware/authz.js";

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

type Page = z.infer<typeof pageQuerySchema>;

/**
 * Whether the caller manages projects, and so sees what anyone deleted. Looking
 * is no write: in a read-only workspace a manager is told `read_only`, which only
 * a role that could otherwise act is told.
 */
function manages(authz: RequestAuthz, policy: PolicyContext): boolean {
  const { actions, denied } = authz.allowedActions(policy, { kind: "workspace", id: authz.repo.workspaceId });
  return actions.includes("manage_projects") || denied?.manage_projects === "read_only";
}

/** One kind's part of a page: what is still waiting, and for anyone but a manager what they deleted. */
type Source = (part: { list: ReturnType<typeof keyset>; waiting: (table: Deletable) => ReturnType<typeof and> }) => Promise<(Item & { cursorKey: string })[]>;
type Deletable = typeof deliverables | typeof versions | typeof projectFiles | typeof rawFolders | typeof projects | typeof projectContainers;

/**
 * One page over several tables, newest deletion first: each is asked for a page
 * of its own after the cursor, and the newest of them make this one.
 */
async function pageOf(
  authz: RequestAuthz,
  policy: PolicyContext,
  where: string,
  { limit, cursor }: Page,
  sources: (readonly [Deletable, Source])[],
) {
  const own = manages(authz, policy) ? null : actorUserId(authz.actor)!;
  const now = new Date();
  const keysetOf = (table: Deletable) =>
    keyset({ list: "deleted", filters: { where }, sortBy: table.deletedAt, id: textId(table.id), direction: "desc", limit, cursor });
  const found = await Promise.all(
    sources.map(([table, source]) =>
      source({
        list: keysetOf(table),
        waiting: (of) => and(gt(of.purgeAfter, now), own === null ? undefined : eq(of.deletedById, own), keysetOf(of).after),
      }),
    ),
  );
  // The order of the queries: (deleted_at, id), both descending, ids by bytes.
  const newest = found.flat().sort((a, b) => (a.cursorKey === b.cursorKey ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.cursorKey < b.cursorKey ? 1 : -1));
  const { items, nextCursor } = keysetOf(sources[0]![0]).page(newest.slice(0, limit + 1), (row) => row.id);
  return { ...(await answer(authz, items)), nextCursor };
}

/** Each with whoever deleted it; only what the caller may restore. */
async function answer(authz: RequestAuthz, items: readonly Item[]) {
  const { repo } = authz;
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
  return { items: mine.map(({ deletedById, ...item }) => ({ ...item, deletedBy: (deletedById && named.get(deletedById)) || null })) };
}

const columnsOf = (table: Exclude<Deletable, typeof versions>) => ({
  id: table.id,
  name: table.name,
  deletedAt: table.deletedAt,
  purgeAfter: table.purgeAfter,
  deletedById: table.deletedById,
});
const as = (kind: DeletedKind, rows: (Omit<Item, "kind"> & { cursorKey: string })[]) => rows.map((row) => ({ kind, ...row }));

/** The deleted rows of one project that are items of their own. */
function deletedOfProject(repo: ScopedRepository, projectId: string): (readonly [Deletable, Source])[] {
  return [
    [
      deliverables,
      async ({ list, waiting }) =>
        as(
          "deliverable",
          await repo
            .select({ ...columnsOf(deliverables), cursorKey: list.key })
            .from(deliverables)
            .where(and(eq(deliverables.projectId, projectId), waiting(deliverables)))
            .orderBy(...list.orderBy)
            .limit(list.fetch),
        ),
    ],
    [
      versions,
      async ({ list, waiting }) => {
        const rows = await repo
          .select({
            id: versions.id,
            name: deliverables.name,
            number: versions.versionNumber,
            deletedAt: versions.deletedAt,
            purgeAfter: versions.purgeAfter,
            deletedById: versions.deletedById,
            cursorKey: list.key,
          })
          .from(versions)
          .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
          // Not the versions of a deleted video: they come back with it.
          .where(and(eq(deliverables.projectId, projectId), isNull(deliverables.deletedAt), waiting(versions)))
          .orderBy(...list.orderBy)
          .limit(list.fetch);
        return as("version", rows.map(({ number, ...row }) => ({ ...row, name: `${row.name} v${number}` })));
      },
    ],
    [
      projectFiles,
      async ({ list, waiting }) =>
        as(
          "project_file",
          await repo
            .select({ ...columnsOf(projectFiles), cursorKey: list.key })
            .from(projectFiles)
            .where(and(eq(projectFiles.projectId, projectId), isNull(projectFiles.rawFolderId), waiting(projectFiles)))
            .orderBy(...list.orderBy)
            .limit(list.fetch),
        ),
    ],
    [
      rawFolders,
      async ({ list, waiting }) =>
        as(
          "raw_folder",
          await repo
            .select({ ...columnsOf(rawFolders), cursorKey: list.key })
            .from(rawFolders)
            .where(and(eq(rawFolders.projectId, projectId), isNull(rawFolders.parentId), waiting(rawFolders)))
            .orderBy(...list.orderBy)
            .limit(list.fetch),
        ),
    ],
  ];
}

/** What no project list can show: deleted projects, and deleted folders above them. */
function deletedOfWorkspace(repo: ScopedRepository): (readonly [Deletable, Source])[] {
  return ([["project", projects], ["project_container", projectContainers]] as const).map(([kind, table]) => [
    table,
    async ({ list, waiting }) =>
      as(
        kind,
        await repo
          .select({ ...columnsOf(table), cursorKey: list.key })
          .from(table)
          .where(waiting(table))
          .orderBy(...list.orderBy)
          .limit(list.fetch),
      ),
  ]);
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

    app.get(
      "/api/v1/workspace/projects/:projectId/deleted",
      { schema: { params: z.object({ projectId: id }), querystring: pageQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const policy = await authz.authorize({ kind: "project", id: projectId }, "view");
        // The team's list: a client sees their project, and nothing that was removed from it.
        if (authz.actor.kind !== "member") throw notFound();
        return pageOf(authz, policy, projectId, request.query, deletedOfProject(authz.repo, projectId));
      },
    );

    app.get("/api/v1/workspace/deleted", { schema: { querystring: pageQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const ref = { kind: "workspace", id: authz.repo.workspaceId } as const;
      const policy = await authz.authorize(ref, "view_studio");
      // Managers only; `assert` answers anyone else as the matrix says.
      if (!manages(authz, policy)) authz.assert(policy, ref, "manage_projects");
      return pageOf(authz, policy, "workspace", request.query, deletedOfWorkspace(authz.repo));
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
