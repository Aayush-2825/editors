import {
  requireWorkspaceMember,
  type AppAuth,
} from "@repo/auth";
import {
  and,
  auditLogs,
  desc,
  eq,
  generateId,
  isNull,
  notificationPreferences,
  notifications,
  type Database,
  createRepository,
} from "@repo/db";
import { findNotificationPreferencesByToken } from "@repo/db/lookups";
import {
  INTERNAL_TENANT_ROLES,
  updateNotificationPreferencesSchema,
  WORKSPACE_ROLES,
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

export interface NotificationRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

const INTERNAL_OR_PLATFORM_ROLES: readonly WorkspaceRole[] = [
  "platform_admin",
  ...INTERNAL_TENANT_ROLES,
];

/** The wire shape keeps `isRead`; storage has only `read_at`. */
const toNotificationWire = <Row extends { readAt: Date | null }>(row: Row) => ({
  ...row,
  isRead: row.readAt !== null,
});

export function createNotificationRoutes(
  deps: NotificationRoutesDeps,
): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  return async (app) => {
    app.get("/api/v1/workspace/notifications", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, ["platform_admin", ...WORKSPACE_ROLES]);

      const rows = await repo
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.workspaceId, ctx.workspaceId),
            eq(notifications.userId, actor.userId),
          ),
        )
        .orderBy(desc(notifications.createdAt))
        .limit(50);

      const unreadCount = rows.filter((r) => r.readAt === null).length;
      return { notifications: rows.map(toNotificationWire), unreadCount };
    });

    app.post(
      "/api/v1/workspace/notifications/:notificationId/read",
      {
        schema: {
          params: z.object({ notificationId: z.string().min(1) }),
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
        requireWorkspaceMember(ctx, ["platform_admin", ...WORKSPACE_ROLES]);

        const [updated] = await repo
          .update(notifications)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(notifications.id, request.params.notificationId),
              eq(notifications.workspaceId, ctx.workspaceId),
              eq(notifications.userId, actor.userId),
            ),
          )
          .returning();

        if (!updated) {
          throw new ApiHttpError(
            404,
            "NOTIFICATION_NOT_FOUND",
            "Notification not found.",
          );
        }

        return { notification: toNotificationWire(updated) };
      },
    );

    app.post("/api/v1/workspace/notifications/read-all", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, ["platform_admin", ...WORKSPACE_ROLES]);

      await repo
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.workspaceId, ctx.workspaceId),
            eq(notifications.userId, actor.userId),
            isNull(notifications.readAt),
          ),
        );

      return { ok: true };
    });

    app.get("/api/v1/workspace/notification-preferences", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, ["platform_admin", ...WORKSPACE_ROLES]);

      let [prefs] = await repo
        .select()
        .from(notificationPreferences)
        .where(
          and(
            eq(notificationPreferences.workspaceId, ctx.workspaceId),
            eq(notificationPreferences.userId, actor.userId),
          ),
        )
        .limit(1);

      if (!prefs) {
        const [created] = await repo
          .insert(notificationPreferences)
          .values({
            id: generateId(),
            workspaceId: ctx.workspaceId,
            userId: actor.userId,
            unsubscribeToken: generateId(),
          })
          .returning();
        prefs = created;
      }

      return { preferences: prefs };
    });

    app.patch(
      "/api/v1/workspace/notification-preferences",
      {
        schema: {
          body: updateNotificationPreferencesSchema,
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
        requireWorkspaceMember(ctx, ["platform_admin", ...WORKSPACE_ROLES]);

        const [existing] = await repo
          .select()
          .from(notificationPreferences)
          .where(
            and(
              eq(notificationPreferences.workspaceId, ctx.workspaceId),
              eq(notificationPreferences.userId, actor.userId),
            ),
          )
          .limit(1);

        if (!existing) {
          const [created] = await repo
            .insert(notificationPreferences)
            .values({
              id: generateId(),
              workspaceId: ctx.workspaceId,
              userId: actor.userId,
              unsubscribeToken: generateId(),
              ...request.body,
            })
            .returning();
          return { preferences: created };
        }

        const [updated] = await repo
          .update(notificationPreferences)
          .set({
            ...request.body,
            updatedAt: new Date(),
          })
          .where(eq(notificationPreferences.id, existing.id))
          .returning();

        return { preferences: updated };
      },
    );

    // RFC 8058 1-click email unsubscribe
    app.post(
      "/api/v1/notifications/unsubscribe/:token",
      {
        schema: {
          params: z.object({ token: z.string().min(1) }),
        },
      },
      async (request) => {
        const found = await findNotificationPreferencesByToken(
          deps.db,
          request.params.token,
        );
        const [updated] = found
          ? await repository
              .systemScope(found.workspaceId, "unsubscribe by token")
              .update(notificationPreferences)
              .set({
                emailApprovals: false,
                emailMentions: false,
                emailDailyDigest: false,
                updatedAt: new Date(),
              })
              .where(eq(notificationPreferences.unsubscribeToken, request.params.token))
              .returning()
          : [];

        if (!updated) {
          throw new ApiHttpError(
            404,
            "INVALID_UNSUBSCRIBE_TOKEN",
            "Unsubscribe token not found.",
          );
        }

        return { unsubscribed: true };
      },
    );

    app.get("/api/v1/workspace/activity", async (request) => {
      const actor = await requireAuthenticatedActor(deps.auth, deps.db, request);
      const ctx = await resolveVerifiedTenantContext(
        deps.db,
        request,
        actor,
        deps.domainConfig,
      );
      const repo = repository.scoped(ctx);
      requireWorkspaceMember(ctx, INTERNAL_OR_PLATFORM_ROLES);

      const rows = await repo
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.workspaceId, ctx.workspaceId))
        .orderBy(desc(auditLogs.createdAt))
        .limit(40);

      return { activity: rows };
    });
  };
}
