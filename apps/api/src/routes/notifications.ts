import type { AppAuth } from "@repo/auth";
import { actorUserId, toPerm } from "@repo/authz";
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
import { updateNotificationPreferencesSchema } from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface NotificationRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
}

/** The wire shape keeps `isRead`; storage has only `read_at`. */
const toNotificationWire = <Row extends { readAt: Date | null }>(row: Row) => ({
  ...row,
  // A8b Inbox rows carry the outbox event id as a bigint, which JSON cannot hold.
  sourceEventId: undefined,
  // This route's answer is frozen; `GET /inbox` is the one that groups.
  groupedIntoId: undefined,
  isRead: row.readAt !== null,
});

export function createNotificationRoutes(
  deps: NotificationRoutesDeps,
): FastifyPluginAsyncZod {
  const repository = createRepository(deps.db);

  /** The caller's own notifications and preferences: any member or client. */
  const own = async (request: FastifyRequest) => {
    const authz = await requireRequestAuthz(deps, request);
    const { repo } = authz;
    const ref = { kind: "workspace", id: repo.workspaceId } as const;
    const policy = await authz.authorize(ref, "manage_notifications");
    return {
      repo,
      workspaceId: repo.workspaceId,
      userId: actorUserId(authz.actor)!,
      _perm: toPerm(authz.allowedActions(policy, ref)),
    };
  };

  return async (app) => {
    app.get("/api/v1/workspace/notifications", async (request) => {
      const { repo, workspaceId, userId, _perm } = await own(request);

      const rows = await repo
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.workspaceId, workspaceId),
            eq(notifications.userId, userId),
          ),
        )
        .orderBy(desc(notifications.createdAt))
        .limit(50);

      const unreadCount = rows.filter((r) => r.readAt === null).length;
      return { notifications: rows.map(toNotificationWire), unreadCount, _perm };
    });

    app.post(
      "/api/v1/workspace/notifications/:notificationId/read",
      {
        schema: {
          params: z.object({ notificationId: z.string().min(1) }),
        },
      },
      async (request) => {
        const { repo, workspaceId, userId } = await own(request);

        const [updated] = await repo
          .update(notifications)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(notifications.id, request.params.notificationId),
              eq(notifications.workspaceId, workspaceId),
              eq(notifications.userId, userId),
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
      const { repo, workspaceId, userId } = await own(request);

      await repo
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.workspaceId, workspaceId),
            eq(notifications.userId, userId),
            isNull(notifications.readAt),
          ),
        );

      return { ok: true };
    });

    app.get("/api/v1/workspace/notification-preferences", async (request) => {
      const { repo, workspaceId, userId, _perm } = await own(request);

      let [prefs] = await repo
        .select()
        .from(notificationPreferences)
        .where(
          and(
            eq(notificationPreferences.workspaceId, workspaceId),
            eq(notificationPreferences.userId, userId),
          ),
        )
        .limit(1);

      if (!prefs) {
        const [created] = await repo
          .insert(notificationPreferences)
          .values({
            id: generateId(),
            workspaceId: workspaceId,
            userId: userId,
            unsubscribeToken: generateId(),
          })
          .returning();
        prefs = created;
      }

      return { preferences: prefs, _perm };
    });

    app.patch(
      "/api/v1/workspace/notification-preferences",
      {
        schema: {
          body: updateNotificationPreferencesSchema,
        },
      },
      async (request) => {
        const { repo, workspaceId, userId, _perm } = await own(request);

        const [existing] = await repo
          .select()
          .from(notificationPreferences)
          .where(
            and(
              eq(notificationPreferences.workspaceId, workspaceId),
              eq(notificationPreferences.userId, userId),
            ),
          )
          .limit(1);

        if (!existing) {
          const [created] = await repo
            .insert(notificationPreferences)
            .values({
              id: generateId(),
              workspaceId: workspaceId,
              userId: userId,
              unsubscribeToken: generateId(),
              ...request.body,
            })
            .returning();
          return { preferences: created, _perm };
        }

        const [updated] = await repo
          .update(notificationPreferences)
          .set({
            ...request.body,
            updatedAt: new Date(),
          })
          .where(eq(notificationPreferences.id, existing.id))
          .returning();

        return { preferences: updated, _perm };
      },
    );

    // RFC 8058 1-click email unsubscribe
    app.post(
      "/api/v1/notifications/unsubscribe/:token",
      {
        // A public lookup by secret id or token (A9): 30 per minute per IP.
        config: { rateLimit: { max: 30, timeWindow: 60_000 } },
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
      const authz = await requireRequestAuthz(deps, request);
      const { repo } = authz;
      const workspaceId = repo.workspaceId;
      await authz.authorize({ kind: "workspace", id: workspaceId }, "view_team");

      const rows = await repo
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.workspaceId, workspaceId))
        .orderBy(desc(auditLogs.createdAt))
        .limit(40);

      return { activity: rows };
    });
  };
}
