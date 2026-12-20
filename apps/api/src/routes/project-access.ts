import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, deny } from "@repo/authz";
import { eq, projectAccessRequests, type Database } from "@repo/db";
import {
  createProjectAccessRequestSchema,
  decideProjectAccessRequestSchema,
  listProjectAccessRequestsSchema,
} from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { decideProjectAccess, listProjectAccessRequests, requestProjectAccess } from "../commands/project-access.js";
import type { DomainConfig } from "../lib/domain.js";
import { idempotently } from "../lib/idempotency.js";
import { getClientIp, getUserAgent } from "../middleware/auth-tenant.js";
import { AuthzDeniedError, requireRequestAuthz, type RequestAuthz } from "../middleware/authz.js";

export interface ProjectAccessRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const audit = (request: FastifyRequest, authz: RequestAuthz) => ({
  actorUserId: actorUserId(authz.actor),
  ipAddress: getClientIp(request),
  userAgent: getUserAgent(request),
});

export function createProjectAccessRoutes(deps: ProjectAccessRoutesDeps): FastifyPluginAsyncZod {
  return async (app) => {
    // Authorized against the workspace alone: asking must not tell whether the project exists.
    app.post(
      "/api/v1/workspace/projects/:projectId/access-requests",
      { schema: { params: z.object({ projectId: z.string().min(1) }), body: createProjectAccessRequestSchema } },
      async (request, reply) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "request_project_access");
        const userId = actorUserId(authz.actor)!;
        return idempotently(
          repo,
          request,
          reply,
          userId,
          (complete) =>
            requestProjectAccess(repo, {
              userId,
              projectId: request.params.projectId,
              message: request.body.message || null,
              audit: audit(request, authz),
              complete,
            }),
          202,
        );
      },
    );

    app.get(
      "/api/v1/workspace/access-requests",
      { schema: { querystring: listProjectAccessRequestsSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "manage_projects");
        const { requests, nextCursor } = await listProjectAccessRequests(repo, request.query);
        // A second check behind the workspace one: each row's project must be viewable.
        // `nextCursor` was taken from the page before this filter, so a dropped row
        // would leave a short page but never stall or repeat the walk. Safe today:
        // only owners and PMs get here, and they may view every project of the
        // workspace, so nothing is dropped and the cursor names no hidden row. A
        // narrower caller of this list must filter in the query instead.
        const policy = await authz.load({ projectIds: requests.map((row) => row.project.id) });
        return {
          requests: requests.filter((row) => authorize(policy, { kind: "project", id: row.project.id }, "view").allow),
          nextCursor,
        };
      },
    );

    app.post(
      "/api/v1/workspace/access-requests/:requestId/decision",
      { schema: { params: z.object({ requestId: z.string().min(1) }), body: decideProjectAccessRequestSchema } },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo } = authz;
        // Owners and PMs only, before the request is looked up.
        await authz.authorize({ kind: "workspace", id: repo.workspaceId }, "manage_projects");
        const [found] = await repo
          .select()
          .from(projectAccessRequests)
          .where(eq(projectAccessRequests.id, request.params.requestId))
          .limit(1);
        if (!found) throw new AuthzDeniedError(deny("not_found"));
        await authz.authorize({ kind: "project", id: found.projectId }, "manage_access");
        return {
          request: await decideProjectAccess(repo, {
            request: found,
            decision: request.body.decision,
            expectedRowVersion: request.body.expectedRowVersion,
            audit: audit(request, authz),
          }),
        };
      },
    );
  };
}
