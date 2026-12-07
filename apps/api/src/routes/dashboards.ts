import {
  requireActiveWritableWorkspace,
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  dashboardLayouts,
  eq,
  generateId,
  type Database,
} from "@repo/db";
import {
  getDefaultDashboardLayoutForRole,
  INTERNAL_TENANT_ROLES,
  puckDashboardLayoutSchema,
  type WorkspaceRole,
} from "@repo/shared";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { DomainConfig } from "../lib/domain.js";
import {
  requireAuthenticatedActor,
  resolveVerifiedTenantContext,
} from "../middleware/auth-tenant.js";

export interface DashboardRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

export function createDashboardRoutes(
  deps: DashboardRoutesDeps,
): FastifyPluginAsyncZod {
  return async (app) => {
    app.get("/api/v1/workspace/dashboard/layout", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

      const [saved] = await deps.db
        .select()
        .from(dashboardLayouts)
        .where(
          and(
            eq(dashboardLayouts.workspaceId, ctx.workspaceId),
            eq(dashboardLayouts.userId, actor.userId),
          ),
        )
        .limit(1);

      return {
        layout: saved?.layout ?? getDefaultDashboardLayoutForRole(ctx.role),
        isCustom: Boolean(saved),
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
        const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
        const ctx = await resolveVerifiedTenantContext(
          deps.db,
          request,
          actor,
          deps.domainConfig,
        );
        requireActiveWritableWorkspace(ctx);
        requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

        const [existing] = await deps.db
          .select({ id: dashboardLayouts.id })
          .from(dashboardLayouts)
          .where(
            and(
              eq(dashboardLayouts.workspaceId, ctx.workspaceId),
              eq(dashboardLayouts.userId, actor.userId),
            ),
          )
          .limit(1);

        const now = new Date();
        if (existing) {
          await deps.db
            .update(dashboardLayouts)
            .set({
              layout: request.body,
              updatedAt: now,
            })
            .where(eq(dashboardLayouts.id, existing.id));
        } else {
          await deps.db.insert(dashboardLayouts).values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            userId: actor.userId,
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
