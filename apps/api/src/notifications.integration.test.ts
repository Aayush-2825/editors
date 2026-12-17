import { createAuth, createRedisClient } from "@repo/auth";
import {
  channels,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  notifications,
  sessions,
  users,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { createNotificationService } from "./services/notifications.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";

function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return "";
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : [setCookieHeader];
  return list
    .map((c) => c.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

describe("apps/api notification pipeline integration tests", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-notif-${runTag}`;
  const workspaceSlug = `notif-studio-${runTag}`;
  const password = "NotificationTest!123";

  const ownerEmail = `notif-owner-${runTag}@example.com`;
  const editorEmail = `notif-editor-${runTag}@example.com`;
  const allEmails = [ownerEmail, editorEmail];

  const domainConfig: DomainConfig = {
    nodeEnv: "test",
    rootDomain: "localhost",
    appDomain: "localhost",
    apiDomain: "localhost",
    realtimeDomain: "localhost",
    appUrl: "http://localhost:3000",
    apiUrl: "http://localhost:4000",
  };

  let app: Awaited<ReturnType<typeof buildApiServer>>;
  let ownerCookies = "";
  let editorCookies = "";
  const queuedEmails: Array<{ to: string; subject: string; type: string }> = [];

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "notification-integration-test-secret-0123456789",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: async () => undefined,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      domainConfig,
      sendEmail: async () => undefined,
      redis,
      rateLimitMax: 500,
      allowPublicSignUp: true,
      notificationService: createNotificationService({
        db: dbHandle.db,
        redis,
        enqueueEmail: async (job) => {
          queuedEmails.push({
            to: job.to,
            subject: job.subject,
            type: job.notificationType,
          });
        },
      }),
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Notification Studio",
      slug: workspaceSlug,
      status: "active",
      payoutsEnabled: false,
    });

    // Public sign-up is invite-only, so seed a pending invitation per member.
    const seedUserId = generateId();
    await dbHandle.db.insert(users).values({
      id: seedUserId,
      name: "Notif Seed",
      email: `notif-seed-${runTag}@example.com`,
      emailVerified: true,
    });
    const expiresAt = new Date(Date.now() + 7 * 86_400_000);
    await dbHandle.db.insert(workspaceMembers).values({
      id: generateId(),
      workspaceId,
      userId: seedUserId,
      role: "agency_owner",
      employmentType: "in_house",
      clientId: null,
    });
    await dbHandle.db.insert(invitations).values([
      {
        id: generateId(),
        workspaceId,
        email: ownerEmail,
        role: "agency_owner",
        status: "pending",
        expiresAt,
        inviterId: seedUserId,
      },
      {
        id: generateId(),
        workspaceId,
        email: editorEmail,
        role: "editor",
        status: "pending",
        expiresAt,
        inviterId: seedUserId,
      },
    ]);

    const signUpRole = async (
      email: string,
      name: string,
      role: "agency_owner" | "editor",
    ) => {
      const r = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin: "http://localhost:3000" },
        payload: { email, password, name },
      });
      expect(r.statusCode).toBe(200);
      // Invite-only sign-up opens no session (A9): sign in.
      const cookies = extractCookies(
        (await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: { origin: "http://localhost:3000" }, payload: { email, password } })).headers["set-cookie"],
      );
      const [u] = await dbHandle.db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      await dbHandle.db.insert(workspaceMembers).values({
        id: generateId(),
        workspaceId,
        userId: u!.id,
        role,
        employmentType: "in_house",
        clientId: null,
      });
      return { cookies, userId: u!.id };
    };

    const owner = await signUpRole(ownerEmail, "Owner Notif", "agency_owner");
    ownerCookies = owner.cookies;
    const editor = await signUpRole(editorEmail, "Editor Notif", "editor");
    editorCookies = editor.cookies;
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [...allEmails, `notif-seed-${runTag}@example.com`]));
    const userIds = userRows.map((u) => u.id);

    await dbHandle.db.delete(notifications).where(eq(notifications.workspaceId, workspaceId));
    await dbHandle.db.delete(channels).where(eq(channels.workspaceId, workspaceId));
    await dbHandle.db.delete(invitations).where(eq(invitations.workspaceId, workspaceId));
    await dbHandle.db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    if (userIds.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, userIds));
      await dbHandle.db.delete(users).where(inArray(users.id, userIds));
    }
    await app.close();
    await redis.quit();
    await dbHandle.pool.end();
  });

  it("stores task assignment notifications and exposes them in the notification centre", async () => {
    const channelResponse = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/channels",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: { kind: "workspace", name: "general" },
    });
    expect(channelResponse.statusCode).toBe(201);
    const channelId = channelResponse.json<{ channel: { id: string } }>().channel.id;

    // A mention in chat creates a persisted, permission-scoped notification.
    const message = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/channels/${channelId}/messages`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { body: "Please review @Owner this cut." },
    });
    expect(message.statusCode).toBe(201);

    const list = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/notifications",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json<{
      notifications: Array<{ id: string; type: string; isRead: boolean }>;
      unreadCount: number;
    }>();
    expect(body.notifications.some((n) => n.type === "mention")).toBe(true);
    expect(body.unreadCount).toBeGreaterThan(0);

    const target = body.notifications.find((n) => n.type === "mention");
    expect(target).toBeTruthy();

    // The same event is queued for asynchronous email delivery.
    expect(
      queuedEmails.some(
        (email) => email.type === "mention" && email.to === ownerEmail,
      ),
    ).toBe(true);

    const read = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/notifications/${target!.id}/read`,
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: {},
    });
    expect(read.statusCode).toBe(200);

    const afterRead = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/notifications",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
    });
    const afterBody = afterRead.json<{
      notifications: Array<{ id: string; isRead: boolean }>;
    }>();
    expect(
      afterBody.notifications.find((n) => n.id === target!.id)?.isRead,
    ).toBe(true);
  });

  it("never exposes another member's notifications", async () => {
    const list = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/notifications",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json<{ notifications: Array<{ type: string }> }>();
    expect(body.notifications.every((n) => n.type !== "mention")).toBe(true);
  });

  it("keeps notification preferences per user and workspace", async () => {
    const update = await app.inject({
      method: "PATCH",
      url: "/api/v1/workspace/notification-preferences",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { emailMentions: false, quietHoursStart: 22, quietHoursEnd: 6 },
    });
    expect(update.statusCode).toBe(200);
    const body = update.json<{
      preferences: {
        emailMentions: boolean;
        quietHoursStart: number | null;
        quietHoursEnd: number | null;
      };
    }>();
    expect(body.preferences.emailMentions).toBe(false);
    expect(body.preferences.quietHoursStart).toBe(22);
    expect(body.preferences.quietHoursEnd).toBe(6);

    const ownerPrefs = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/notification-preferences",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
    });
    const ownerBody = ownerPrefs.json<{
      preferences: { emailMentions: boolean };
    }>();
    expect(ownerBody.preferences.emailMentions).toBe(true);
  });
});
