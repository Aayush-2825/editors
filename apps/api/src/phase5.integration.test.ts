import { createAuth, createRedisClient } from "@repo/auth";
import {
  channels,
  clients,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  notifications,
  projectMemberAssignments,
  projects,
  sessions,
  users,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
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

describe("apps/api Phase 5 integration tests (Chat, DM Policy, Notifications & FTS)", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-p5-${runTag}`;
  const workspaceSlug = `p5-studio-${runTag}`;
  const clientId = `client-p5-${runTag}`;
  const projectId = `proj-p5-${runTag}`;
  const password = "Phase5Password!123";

  const ownerEmail = `p5-owner-${runTag}@example.com`;
  const editorEmail = `p5-editor-${runTag}@example.com`;
  const scriptEmail = `p5-script-${runTag}@example.com`;
  const clientEmail = `p5-client-${runTag}@example.com`;
  const allEmails = [ownerEmail, editorEmail, scriptEmail, clientEmail];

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
  const publishedChatEvents: Array<Record<string, unknown>> = [];
  let ownerCookies = "";
  let editorCookies = "";
  let scriptCookies = "";
  let clientCookies = "";
  let editorMemberId = "";
  let scriptUserId = "";
  let scriptMemberId = "";

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "phase5-integration-test-secret-0123456789abcdef",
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
      publishChatEvent: async (event) => {
        publishedChatEvents.push(event as unknown as Record<string, unknown>);
      },
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Phase 5 Studio",
      slug: workspaceSlug,
      status: "active",
      payoutsEnabled: false,
    });
    await dbHandle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "P5 Client",
    });

    const seedId = generateId();
    await dbHandle.db.insert(users).values({
      id: seedId,
      name: "P5 Seed",
      email: `p5-seed-${runTag}@example.com`,
      emailVerified: true,
    });

    const exp = new Date(Date.now() + 7 * 86400000);
    await dbHandle.db.insert(invitations).values([
      { id: generateId(), workspaceId, email: ownerEmail, role: "agency_owner", status: "pending", expiresAt: exp, inviterId: seedId },
      { id: generateId(), workspaceId, email: editorEmail, role: "editor", status: "pending", expiresAt: exp, inviterId: seedId },
      { id: generateId(), workspaceId, email: scriptEmail, role: "scriptwriter", status: "pending", expiresAt: exp, inviterId: seedId },
      { id: generateId(), workspaceId, email: clientEmail, role: "client_reviewer", clientId, status: "pending", expiresAt: exp, inviterId: seedId },
    ]);

    const signUpRole = async (email: string, name: string, role: "agency_owner" | "editor" | "scriptwriter" | "client_reviewer") => {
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
      const [u] = await dbHandle.db.select().from(users).where(eq(users.email, email)).limit(1);
      const memberId = generateId();
      await dbHandle.db.insert(workspaceMembers).values({
        id: memberId,
        workspaceId,
        userId: u!.id,
        role,
        employmentType: role === "client_reviewer" ? "client_contact" : "in_house",
        clientId: role === "client_reviewer" ? clientId : null,
      });
      return { cookies, userId: u!.id, memberId };
    };

    ownerCookies = (await signUpRole(ownerEmail, "Owner P5", "agency_owner")).cookies;
    const ed = await signUpRole(editorEmail, "Editor P5", "editor");
    editorCookies = ed.cookies;
    editorMemberId = ed.memberId;

    const sc = await signUpRole(scriptEmail, "Script P5", "scriptwriter");
    scriptCookies = sc.cookies;
    scriptUserId = sc.userId;
    scriptMemberId = sc.memberId;

    clientCookies = (await signUpRole(clientEmail, "Client P5", "client_reviewer")).cookies;

    await dbHandle.db.insert(projects).values({
      id: projectId,
      workspaceId,
      clientId,
      name: "Nebula Documentary Cut",
      description: "Flagship aerospace film",
      status: "active",
    });
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [...allEmails, `p5-seed-${runTag}@example.com`]));
    const userIds = userRows.map((u) => u.id);

    await dbHandle.db.delete(notifications).where(eq(notifications.workspaceId, workspaceId));
    await dbHandle.db.delete(channels).where(eq(channels.workspaceId, workspaceId));
    await dbHandle.db.delete(projects).where(eq(projects.workspaceId, workspaceId));
    await dbHandle.db.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    await dbHandle.db.delete(invitations).where(eq(invitations.workspaceId, workspaceId));
    await dbHandle.db.delete(clients).where(eq(clients.workspaceId, workspaceId));
    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    if (userIds.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, userIds));
      await dbHandle.db.delete(users).where(inArray(users.id, userIds));
    }
    await app.close();
    await redis.quit();
    await dbHandle.pool.end();
  });

  it("enforces DM policy boundaries, chat channel RBAC, notifications, and Postgres FTS scoping", async () => {
    // 1. client_reviewer gets 403 on workspace channels
    const clientChans = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/channels",
      headers: { cookie: clientCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(clientChans.statusCode).toBe(403);

    const projectChannelResponse = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/channels",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: { kind: "project", name: "private-cuts", projectId },
    });
    expect(projectChannelResponse.statusCode).toBe(201);
    const projectChannelId =
      projectChannelResponse.json<{ channel: { id: string } }>().channel.id;

    const privateMessage = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/channels/${projectChannelId}/messages`,
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: { body: "Secret project cut review notes." },
    });
    expect(privateMessage.statusCode).toBe(201);
    expect(publishedChatEvents.at(-1)).toMatchObject({
      type: "message.created",
      message: { body: "Secret project cut review notes." },
    });

    const editorChannelsBeforeAssignment = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/channels",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(
      editorChannelsBeforeAssignment
        .json<{ channels: Array<{ id: string }> }>()
        .channels.some((channel) => channel.id === projectChannelId),
    ).toBe(false);

    const editorProjectMessagesBeforeAssignment = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/channels/${projectChannelId}/messages`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(editorProjectMessagesBeforeAssignment.statusCode).toBe(403);

    const editorSearchBeforeAssignment = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/search?q=Secret%20project%20cut",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(editorSearchBeforeAssignment.statusCode).toBe(200);
    expect(
      editorSearchBeforeAssignment.json<{ messages: unknown[] }>().messages,
    ).toHaveLength(0);

    // Editor cannot cold-DM Scriptwriter without a shared active project.
    const blockedDm = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/dms",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { recipientUserId: scriptUserId },
    });
    expect(blockedDm.statusCode).toBe(403);
    expect(blockedDm.json<{ code: string }>().code).toBe("DM_POLICY_BLOCKED");

    // 3. Assign both Editor and Scriptwriter to the same project -> DM succeeds
    await dbHandle.db.insert(projectMemberAssignments).values([
      { id: generateId(), workspaceId, projectId, memberId: editorMemberId },
      { id: generateId(), workspaceId, projectId, memberId: scriptMemberId },
    ]);

    const editorChannelsAfterAssignment = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/channels",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(
      editorChannelsAfterAssignment
        .json<{ channels: Array<{ id: string }> }>()
        .channels.some((channel) => channel.id === projectChannelId),
    ).toBe(true);

    const editorProjectMessagesAfterAssignment = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/channels/${projectChannelId}/messages`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(editorProjectMessagesAfterAssignment.statusCode).toBe(200);

    const editorSearchAfterAssignment = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/search?q=Secret%20project%20cut",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(
      editorSearchAfterAssignment.json<{ messages: unknown[] }>().messages,
    ).toHaveLength(1);

    const allowedDm = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/dms",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { recipientUserId: scriptUserId },
    });
    expect(allowedDm.statusCode).toBe(201);
    const dmChannelId = allowedDm.json<{ channel: { id: string } }>().channel.id;

    // 4. Send DM message -> triggers notification for Scriptwriter
    const sendMsg = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/channels/${dmChannelId}/messages`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { body: "Check the Nebula audio stem timing." },
    });
    expect(sendMsg.statusCode).toBe(201);
    const sentMessageId = sendMsg.json<{ message: { id: string } }>().message.id;

    const scriptNotifs = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/notifications",
      headers: { cookie: scriptCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(scriptNotifs.statusCode).toBe(200);
    expect(scriptNotifs.json<{ unreadCount: number }>().unreadCount).toBe(1);
    const notifId = scriptNotifs.json<{ notifications: Array<{ id: string }> }>().notifications[0]!.id;

    const markRead = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/notifications/${notifId}/read`,
      headers: { cookie: scriptCookies, "x-workspace-slug": workspaceSlug },
      payload: {},
    });
    expect(markRead.statusCode).toBe(200);

    const edited = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/messages/${sentMessageId}`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { body: "Updated Nebula audio stem timing." },
    });
    expect(edited.statusCode).toBe(200);
    expect(publishedChatEvents.at(-1)).toMatchObject({
      type: "message.updated",
      message: { id: sentMessageId, body: "Updated Nebula audio stem timing." },
    });

    const reacted = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/messages/${sentMessageId}/reactions`,
      headers: { cookie: scriptCookies, "x-workspace-slug": workspaceSlug },
      payload: { emoji: "🔥" },
    });
    expect(reacted.statusCode).toBe(200);
    expect(publishedChatEvents.at(-1)).toMatchObject({
      type: "message.reaction",
      mutation: { emoji: "🔥", added: true },
    });

    const pinned = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/messages/${privateMessage.json<{ message: { id: string } }>().message.id}/pin`,
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: { pinned: true },
    });
    expect(pinned.statusCode, JSON.stringify(pinned.json())).toBe(200);
    expect(publishedChatEvents.at(-1)).toMatchObject({
      type: "message.pinned",
      mutation: { isPinned: true },
    });

    // 5. FTS search: Owner & Editor find Nebula project + message; Client sees zero internal messages
    const ownerSearch = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/search?q=Nebula",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(ownerSearch.statusCode).toBe(200);
    expect(ownerSearch.json<{ projects: unknown[] }>().projects.length).toBeGreaterThan(0);

    const clientSearch = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/search?q=Nebula",
      headers: { cookie: clientCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(clientSearch.statusCode).toBe(200);
    expect(clientSearch.json<{ messages: unknown[] }>().messages).toHaveLength(0);
    expect(clientSearch.json<{ tasks: unknown[] }>().tasks).toHaveLength(0);
  });
});
