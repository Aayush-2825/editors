/**
 * Tree A: client → containers → Production Project (FOLDERS-V2-AND-HIERARCHY-PLAN
 * §3–§5). A container grants nothing: what a caller sees climbs from the projects
 * that give them a place (`placedProjectCondition`), so a hidden branch is neither
 * named nor counted, and answers as an unknown id does. No response has an email.
 */
import type { AppAuth } from "@repo/auth";
import {
  actorUserId,
  authorize,
  clientDeliverableCondition,
  hasPlaceInTree,
  placedProjectCondition,
  toPerm,
  visibleDeliverableCondition,
  visibleRawCondition,
  type PolicyContext,
} from "@repo/authz";
import {
  and,
  asc,
  clientName,
  clients,
  count,
  deliverables,
  eq,
  ilike,
  inArray,
  isNull,
  keyset,
  or,
  projectContainers,
  projectMemberAssignments,
  projectName,
  projects,
  users,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import {
  createContainerSchema,
  deleteContainerQuerySchema,
  hierarchyClientsQuerySchema,
  hierarchyNodesQuerySchema,
  moveContainerSchema,
  NO_CLIENT_ROOT,
  placeProjectSchema,
  renameContainerSchema,
  type HierarchyCrumb,
  type ProjectSection,
  type ProjectTab,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { containers as commands } from "../commands/containers.js";
import type { AuditSource } from "../commands/support.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { containing } from "../lib/search.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { AuthzDeniedError, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface HierarchyRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const containerParams = z.object({ containerId: z.string().min(1) });
const projectParams = z.object({ projectId: z.string().min(1) });

const auditOf = (authz: RequestAuthz, request: FastifyRequest): AuditSource => ({
  actorUserId: actorUserId(authz.actor),
  ipAddress: getClientIp(request),
  userAgent: getUserAgent(request),
});

/** People named in the header of a project; the rest are a number. */
const HEADER_PEOPLE = 5;

/** A client root nobody may know of: the same answer as for a container. */
const notFound = () => new AuthzDeniedError({ allow: false, status: 404, reason: "not_found" });

const clientCrumb = (id: string | null, name: string | null): HierarchyCrumb => ({
  nodeType: "client",
  id: id ?? NO_CLIENT_ROOT,
  name: name ?? "No client",
});

/** From the client down to the container. The caller has been allowed to view that container. */
export async function containerPath(repo: ScopedRepository, containerId: string): Promise<HierarchyCrumb[]> {
  const steps = await repo.containers.path(containerId);
  const [top] = steps;
  if (!top) throw notFound(); // Deleted since it was authorized.
  return [
    clientCrumb(top.clientId, top.clientName),
    ...steps.map(({ id, name }) => ({ nodeType: "container" as const, id, name })),
  ];
}

/** What the caller may do directly under a client: it is no resource of its own. */
function rootPerm(authz: RequestAuthz, policy: PolicyContext) {
  const { actions, denied } = authz.allowedActions(policy, { kind: "workspace", id: authz.repo.workspaceId });
  const { manage_projects } = denied;
  return toPerm({
    actions: actions.filter((action) => action === "view" || action === "manage_projects"),
    denied: manage_projects ? { manage_projects } : {},
  });
}

export function createHierarchyRoutes(deps: HierarchyRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/hierarchy/clients", { schema: { querystring: hierarchyClientsQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const policy = await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view_studio");
      const placed = placedProjectCondition(policy);
      const { search, cursor, limit } = request.query;

      const keys = keyset({
        list: "hierarchy-clients",
        filters: { search },
        sortBy: clientName,
        id: clients.id,
        direction: "asc",
        limit,
        cursor,
      });
      const rows = await repo
        .select({ id: clients.id, name: clients.name, cursorKey: keys.key })
        .from(clients)
        .where(
          and(
            // A manager sees every client; anyone else those with a project of theirs.
            placed && inArray(clients.id, repo.select({ id: projects.clientId }).from(projects).where(placed)),
            search === undefined ? undefined : ilike(clients.name, containing(search)),
            keys.after,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);

      const totals = await repo
        .select({ clientId: projects.clientId, total: count() })
        .from(projects)
        .where(and(or(inArray(projects.clientId, items.map((row) => row.id)), isNull(projects.clientId)), isNull(projects.deletedAt), placed))
        .groupBy(projects.clientId);
      const totalOf = new Map(totals.map((row) => [row.clientId, row.total]));
      // The "No client" root shows when it holds something the caller sees; an empty container is a manager's.
      const loose = placed
        ? []
        : await repo
            .select({ id: projectContainers.id })
            .from(projectContainers)
            .where(and(eq(projectContainers.rootKey, NO_CLIENT_ROOT), isNull(projectContainers.deletedAt)))
            .limit(1);
      const unassigned = totalOf.get(null) ?? 0;

      return {
        clients: items.map(({ id, name }) => ({
          id,
          name,
          counts: { projects: totalOf.get(id) ?? 0 },
          _perm: rootPerm(authz, policy),
        })),
        unassigned: unassigned > 0 || loose.length > 0 ? { counts: { projects: unassigned } } : null,
        nextCursor,
      };
    });

    app.get("/api/v1/workspace/hierarchy/nodes", { schema: { querystring: hierarchyNodesQuerySchema } }, async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const { clientId: askedClient, parentId = null, sort, cursor, limit } = request.query;
      const policy = await authz.load({ containerIds: parentId === null ? [] : [parentId] });
      authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "view_studio");
      const placed = placedProjectCondition(policy);

      let rootKey: string;
      let path: HierarchyCrumb[];
      if (parentId !== null) {
        authz.assert(policy, { kind: "project_container", id: parentId }, "view");
        rootKey = policy.containers.get(parentId)!.clientId ?? NO_CLIENT_ROOT;
        if (askedClient !== undefined && askedClient !== rootKey) throw notFound();
        path = await containerPath(repo, parentId);
      } else {
        rootKey = askedClient!;
        path = [await visibleRoot(repo, rootKey, placed)];
      }

      const containers = cursor === undefined ? await repo.containers.children({ rootKey, parentId, placed }) : [];
      const keys = keyset({
        list: "hierarchy-nodes",
        filters: { rootKey, parentId: parentId ?? undefined },
        sortBy: sort === "name_asc" ? projectName : projects.updatedAt,
        id: projects.id,
        direction: sort === "name_asc" ? "asc" : "desc",
        limit,
        cursor,
      });
      const rows = await repo
        .select({
          id: projects.id,
          name: projects.name,
          status: projects.status,
          dueAt: projects.dueAt,
          cursorKey: keys.key,
        })
        .from(projects)
        .where(
          and(
            eq(projects.rootKey, rootKey),
            parentId === null ? isNull(projects.containerId) : eq(projects.containerId, parentId),
            isNull(projects.deletedAt),
            placed,
            keys.after,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.fetch);
      const { items, nextCursor } = keys.page(rows, (row) => row.id);
      const projectIds = items.map((row) => row.id);

      const videos = await repo
        .select({ projectId: deliverables.projectId, total: count() })
        .from(deliverables)
        .where(
          and(
            inArray(deliverables.projectId, projectIds),
            isNull(deliverables.deletedAt),
            eq(deliverables.isArchived, false),
            visibleDeliverableCondition(policy),
          ),
        )
        .groupBy(deliverables.projectId);
      const videosOf = new Map(videos.map((row) => [row.projectId, row.total]));
      const perms = await authz.load({ projectIds, containerIds: containers.map((row) => row.id) });

      return {
        path,
        containers: containers
          .filter((row) => authorize(perms, { kind: "project_container", id: row.id }, "view").allow)
          .map((row) => ({
            nodeType: "container" as const,
            id: row.id,
            name: row.name,
            counts: { containers: row.containers, projects: row.projects },
            rowVersion: row.rowVersion,
            _perm: toPerm(authz.allowedActions(perms, { kind: "project_container", id: row.id }), row.rowVersion),
          })),
        projects: items
          .filter((row) => authorize(perms, { kind: "project", id: row.id }, "view").allow)
          .map((row) => ({
            nodeType: "production" as const,
            ...row,
            counts: { videos: videosOf.get(row.id) ?? 0 },
            _perm: toPerm(authz.allowedActions(perms, { kind: "project", id: row.id })),
          })),
        nextCursor,
      };
    });

    app.get(
      "/api/v1/workspace/projects/:projectId/workspace",
      { schema: { params: projectParams } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const { projectId } = request.params;
        const ref = { kind: "project", id: projectId } as const;
        const workspaceRef = { kind: "workspace", id: repo.workspaceId } as const;
        const policy = await authz.load({ projectIds: [projectId] });
        // Staff first: a client may view the project too, and must not reach its people, sections or place.
        authz.assert(policy, workspaceRef, "view_studio");
        authz.assert(policy, ref, "view");

        const [row] = await repo
          .select({
            id: projects.id,
            name: projects.name,
            status: projects.status,
            dueAt: projects.dueAt,
            containerId: projects.containerId,
            clientId: projects.clientId,
            clientName: clients.name,
          })
          .from(projects)
          .leftJoin(clients, eq(clients.id, projects.clientId))
          .where(eq(projects.id, projectId))
          .limit(1);
        if (!row) throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");
        const { containerId, clientId, clientName: nameOfClient, ...project } = row;

        // Someone here only through a task sees the project and its client's name: no place in
        // the tree, no people, and no section beyond their own videos and the raw items
        // assigned to them, if there are any (FH §3, §13).
        const placed = hasPlaceInTree(policy, projectId);
        const path = !placed
          ? []
          : containerId === null
            ? [clientCrumb(clientId, nameOfClient)]
            : await containerPath(repo, containerId);
        const people = placed ? await peopleOf(repo, projectId) : [];
        // The canvas is the project's: a task there does not open it.
        const tabs: ProjectTab[] = placed ? ["normal", "canvas"] : ["normal"];
        const sections: ProjectSection[] = placed
          ? ["edited", "raw", "script"]
          : (await repo.raw.any(projectId, visibleRawCondition(policy, projectId)))
            ? ["edited", "raw"]
            : ["edited"];

        return {
          project: {
            ...project,
            client: clientId === null ? null : { id: clientId, name: nameOfClient },
            _perm: toPerm(authz.allowedActions(policy, ref)),
          },
          path,
          people: people.slice(0, HEADER_PEOPLE),
          peopleCount: people.length,
          tabs,
          sections,
          canManageShares: authorize(policy, workspaceRef, "view_share_links").allow,
        };
      },
    );

    app.post(
      "/api/v1/workspace/hierarchy/containers",
      { schema: { body: createContainerSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        const { clientId: askedClient, parentId = null, name } = request.body;
        const policy = await authz.load({ containerIds: parentId === null ? [] : [parentId] });
        authz.assert(policy, { kind: "workspace", id: repo.workspaceId }, "manage_projects");
        let root = askedClient;
        if (parentId !== null) {
          authz.assert(policy, { kind: "project_container", id: parentId }, "view");
          root = policy.containers.get(parentId)!.clientId ?? NO_CLIENT_ROOT;
          if (askedClient !== undefined && askedClient !== root) throw notFound();
        }
        const input = { clientId: root === NO_CLIENT_ROOT ? null : root!, parentId, name, audit: auditOf(authz, request) };
        return idempotently(repo, request, reply, actorUserId(authz.actor)!, (complete) => commands.create(repo, input, complete));
      },
    );

    /** The container the caller may change, with what every change needs. */
    const changeOf = (authz: RequestAuthz, policy: PolicyContext, containerId: string, request: FastifyRequest) => ({
      containerId,
      clientId: policy.containers.get(containerId)!.clientId,
      audit: auditOf(authz, request),
    });

    app.patch(
      "/api/v1/workspace/hierarchy/containers/:containerId",
      { schema: { params: containerParams, body: renameContainerSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { containerId } = request.params;
        const policy = await authz.authorize({ kind: "project_container", id: containerId }, "update");
        return commands.rename(authz.repo, { ...changeOf(authz, policy, containerId, request), ...request.body });
      },
    );

    app.post(
      "/api/v1/workspace/hierarchy/containers/:containerId/move",
      { schema: { params: containerParams, body: moveContainerSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { containerId } = request.params;
        const { parentId } = request.body;
        const policy = await authz.load({ containerIds: parentId === null ? [containerId] : [containerId, parentId] });
        authz.assert(policy, { kind: "project_container", id: containerId }, "update");
        if (parentId !== null) authz.assert(policy, { kind: "project_container", id: parentId }, "view");
        return commands.move(authz.repo, { ...changeOf(authz, policy, containerId, request), ...request.body });
      },
    );

    app.delete(
      "/api/v1/workspace/hierarchy/containers/:containerId",
      { schema: { params: containerParams, querystring: deleteContainerQuerySchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { containerId } = request.params;
        const policy = await authz.authorize({ kind: "project_container", id: containerId }, "delete");
        return commands.remove(authz.repo, { ...changeOf(authz, policy, containerId, request), ...request.query });
      },
    );

    app.put(
      "/api/v1/workspace/projects/:projectId/placement",
      { schema: { params: projectParams, body: placeProjectSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { projectId } = request.params;
        const { containerId } = request.body;
        const policy = await authz.load({ projectIds: [projectId], containerIds: containerId === null ? [] : [containerId] });
        authz.assert(policy, { kind: "project", id: projectId }, "update");
        if (containerId !== null) authz.assert(policy, { kind: "project_container", id: containerId }, "view");
        return commands.place(authz.repo, { projectId, ...request.body, audit: auditOf(authz, request) });
      },
    );

    app.get("/api/v1/workspace/portal/hierarchy", async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      const policy = await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "view");
      // Staff have the tree above; this one is the client's.
      if (actor.kind !== "client") throw new AuthzDeniedError({ allow: false, status: 403, reason: "role" });

      const [client] = await repo
        .select({ id: clients.id, name: clients.name })
        .from(clients)
        .where(eq(clients.id, actor.clientId))
        .limit(1);
      const tree = await repo.containers.placedTree(placedProjectCondition(policy)!, clientDeliverableCondition(policy));

      // Counted from what is shown, so no number can hint at more.
      const parentOf = new Map(tree.containers.map((row) => [row.id, row.parentId]));
      const counts = new Map(tree.containers.map((row) => [row.id, { containers: 0, projects: 0 }]));
      const climb = (from: string | null, kind: "containers" | "projects") => {
        for (let at = from; at !== null; at = parentOf.get(at) ?? null) counts.get(at)![kind] += 1;
      };
      for (const row of tree.containers) climb(row.parentId, "containers");
      for (const row of tree.projects) climb(row.containerId, "projects");

      return {
        client: client ?? null,
        containers: tree.containers.map(({ id, parentId, name }) => ({
          nodeType: "container" as const,
          id,
          parentId,
          name,
          counts: counts.get(id)!,
        })),
        projects: tree.projects.map(({ id, containerId, name, status, dueAt, videos }) => ({
          nodeType: "production" as const,
          id,
          containerId,
          name,
          status,
          dueAt,
          counts: { videos },
        })),
      };
    });
  };
}

/** The client's crumb when the caller has something under it; a manager may open an empty one. */
async function visibleRoot(
  repo: ScopedRepository,
  rootKey: string,
  placed: ReturnType<typeof placedProjectCondition>,
): Promise<HierarchyCrumb> {
  const below = repo.select({ id: projects.id }).from(projects).where(and(eq(projects.rootKey, rootKey), placed)).limit(1);
  if (rootKey === NO_CLIENT_ROOT) {
    if (placed && (await below).length === 0) throw notFound();
    return clientCrumb(null, null);
  }
  const [client] = await repo
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(and(eq(clients.id, rootKey), placed && inArray(clients.id, repo.select({ id: projects.clientId }).from(projects).where(placed))))
    .limit(1);
  if (!client) throw notFound();
  return clientCrumb(client.id, client.name);
}

/** Staff assigned to a project, by name, with their role. Never an address. */
async function peopleOf(repo: ScopedRepository, projectId: string) {
  const rows = await repo
    .selectDistinct({ memberId: projectMemberAssignments.memberId, name: users.name, role: workspaceMembers.role })
    .from(projectMemberAssignments)
    .innerJoin(workspaceMembers, eq(workspaceMembers.id, projectMemberAssignments.memberId))
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(projectMemberAssignments.projectId, projectId))
    .orderBy(asc(users.name), asc(projectMemberAssignments.memberId));
  return rows.map(({ name, role }) => ({ name, role }));
}
