import type { AppAuth } from "@repo/auth";
import { actorUserId, toPerm } from "@repo/authz";
import {
  and,
  dashboardLayouts,
  eq,
  generateId,
  type Database,
} from "@repo/db";
import { getDefaultDashboardLayoutForRole, puckDashboardLayoutSchema } from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { DomainConfig } from "../lib/domain.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface DashboardRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

export function createDashboardRoutes(
  deps: DashboardRoutesDeps,
): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/dashboard/layout", async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const { repo, actor } = authz;
      const ref = { kind: "workspace", id: repo.workspaceId } as const;
      const policy = await authz.authorize(ref, "view_studio");

      const [saved] = await repo
        .select()
        .from(dashboardLayouts)
        .where(
          and(
            eq(dashboardLayouts.workspaceId, repo.workspaceId),
            eq(dashboardLayouts.userId, actorUserId(actor)!),
          ),
        )
        .limit(1);

      // `view_studio` allows members only.
      const role = actor.kind === "member" ? actor.role : null;
      return {
        layout: saved?.layout ?? getDefaultDashboardLayoutForRole(role!),
        isCustom: Boolean(saved),
        _perm: toPerm(authz.allowedActions(policy, ref)),
      };
    });

    app.put(
      "/api/v1/workspace/dashboard/layout",
      {
        schema: {
          body: puckDashboardLayoutSchema,
        },
      },
      async (request) => {
        const authz = await requireRequestAuthz(deps, request);
        const { repo, actor } = authz;
        const workspaceId = repo.workspaceId;
        await authz.authorize({ kind: "workspace", id: workspaceId }, "save_dashboard");
        const userId = actorUserId(actor)!;

        const [existing] = await repo
          .select({ id: dashboardLayouts.id })
          .from(dashboardLayouts)
          .where(
            and(
              eq(dashboardLayouts.workspaceId, workspaceId),
              eq(dashboardLayouts.userId, userId),
            ),
          )
          .limit(1);

        const now = new Date();
        if (existing) {
          await repo
            .update(dashboardLayouts)
            .set({
              layout: request.body,
              updatedAt: now,
            })
            .where(eq(dashboardLayouts.id, existing.id));
        } else {
          await repo.insert(dashboardLayouts).values({
            id: generateId(),
            workspaceId: workspaceId,
            userId: userId,
            layout: request.body,
            createdAt: now,
            updatedAt: now,
          });
        }

        return { layout: request.body, isCustom: true };
      },
    );
  };
}
