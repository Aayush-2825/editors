import type { AppAuth } from "@repo/auth";
import { actorUserId, authorize, toPerm } from "@repo/authz";
import type { ShareTokens } from "@repo/commands";
import {
  and,
  desc,
  eq,
  generateId,
  isNull,
  notificationPreferences,
  notifications,
  type Database,
  createRepository, inLiveProject
} from "@repo/db";
import { findEmailDeliveryById, findNotificationPreferencesByToken } from "@repo/db/lookups";
import { updateNotificationPreferencesSchema } from "@repo/shared";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod, ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { stopGuestEmails } from "../commands/guests.js";
import { auditPage } from "../lib/audit-view.js";
import type { DomainConfig } from "../lib/domain.js";
import { ApiHttpError } from "../lib/errors.js";
import { requireRequestAuthz } from "../middleware/authz.js";

export interface NotificationRoutesDeps {
  db: Database;
  auth: Pick<AppAuth, "api">;
  domainConfig: DomainConfig;
  shareTokens: ShareTokens;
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

/** No script, no address and no name: whoever holds the mail may forward it. */
const stopEmailsPage = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Emails from Codec Studio</title></head><body><main><h1>Emails from Codec Studio</h1>${body}</main></body></html>`;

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
      /** A client's daily digest is off until they ask for it (CONVERSATIONS-PLAN Q4). */
      defaults: authz.actor.kind === "client" ? { emailDailyDigest: false } : {},
      _perm: toPerm(authz.allowedActions(policy, ref)),
    };
  };

  /** A guest's mails about one link, or every kind of mail to a member; false for a token nobody was given. */
  async function unsubscribe(token: string): Promise<boolean> {
    const deliveryId = deps.shareTokens.readStopEmailsToken(token);
    if (deliveryId !== null) {
      const mail = await findEmailDeliveryById(deps.db, deliveryId);
      return mail !== null && stopGuestEmails(repository.systemScope(mail.workspaceId, "stop guest mails"), deliveryId);
    }
    const found = await findNotificationPreferencesByToken(deps.db, token);
    if (!found) return false;
    const updated = await repository
      .systemScope(found.workspaceId, "unsubscribe by token")
      .update(notificationPreferences)
      .set({ emailApprovals: false, emailMentions: false, emailDailyDigest: false, updatedAt: new Date() })
      .where(eq(notificationPreferences.unsubscribeToken, token))
      .returning({ id: notificationPreferences.id });
    return updated.length > 0;
  }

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
            inLiveProject(notifications.projectId),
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
      const { repo, workspaceId, userId, defaults, _perm } = await own(request);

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
            ...defaults,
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
        const { repo, workspaceId, userId, defaults, _perm } = await own(request);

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
              ...defaults,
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

    // Mail programs post a form here (RFC 8058), so these two routes read one, and no other does.
    await app.register(async (open) => {
      const forms = ["application/x-www-form-urlencoded", "multipart/form-data"];
      open.addContentTypeParser(forms, { parseAs: "string" }, (_request, _body, done) => done(null, {}));
      const schema = { params: z.object({ token: z.string().min(1) }) };
      // A public lookup by secret id or token (A9): 30 per minute per IP.
      const config = { rateLimit: { max: 30, timeWindow: 60_000 } };
      const typed = open.withTypeProvider<ZodTypeProvider>();

      // Opening the link changes nothing: mail scanners open every link they see.
      typed.get("/api/v1/notifications/unsubscribe/:token", { config, schema }, async (_request, reply) =>
        reply.type("text/html; charset=utf-8").send(stopEmailsPage('<form method="post"><button>Stop these emails</button></form>')),
      );

      typed.post("/api/v1/notifications/unsubscribe/:token", { config, schema }, async (request, reply) => {
        if (!(await unsubscribe(request.params.token))) {
          throw new ApiHttpError(404, "INVALID_UNSUBSCRIBE_TOKEN", "Unsubscribe token not found.");
        }
        if (!request.headers.accept?.includes("text/html")) return { unsubscribed: true };
        return reply.type("text/html; charset=utf-8").send(stopEmailsPage("<p>Done. You will not get more emails like the one you came from.</p>"));
      });
    });

    app.get("/api/v1/workspace/activity", async (request) => {
      const authz = await requireRequestAuthz(deps, request);
      const ref = { kind: "workspace", id: authz.repo.workspaceId } as const;
      const policy = await authz.authorize(ref, "view_team");
      const owner = authorize(policy, ref, "view_billing").allow;
      const { entries } = await auditPage(authz.repo, policy, { owner, limit: 40 });
      return { activity: entries };
    });
  };
}
