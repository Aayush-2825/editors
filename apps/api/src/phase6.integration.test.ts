import { createAuth, createRedisClient } from "@repo/auth";
import {
  clients,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  projects,
  sessions,
  users,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMailbox, signUpInvited } from "../test/invited-user.js";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";


describe("apps/api Phase 6 + Auth Handoff + Discord Chat RBAC integration tests", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-p6-${runTag}`;
  const mailbox = createMailbox();
  const workspaceSlug = `p6-studio-${runTag}`;
  const clientId = `client-p6-${runTag}`;

  const ownerEmail = `owner-p6-${runTag}@example.com`;
  const editorEmail = `editor-p6-${runTag}@example.com`;
  const scriptEmail = `script-p6-${runTag}@example.com`;
  const clientEmail = `client-p6-${runTag}@example.com`;
  const inviterUserId = `inviter-p6-${runTag}`;
  const password = "Phase6Password!123";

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
  let scriptCookies = "";
  let clientCookies = "";

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "phase6-integration-test-secret-0123456789abcdef",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: mailbox.send,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      redis,
      domainConfig,
      rateLimitMax: 1000,
      sendEmail: async () => undefined,
      logger: false,
      // No live server runs here; `script-live.ts` in apps/realtime has its own suites.
      liveScripts: {
        read: async () => ({ yjsState: "", plainText: "What everyone has", content: [] }),
        restore: async () => undefined,
        accessChanged: async () => undefined,
      },
    });

    await dbHandle.db.insert(users).values({
      id: inviterUserId,
      email: `inviter-p6-${runTag}@example.com`,
      name: "Inviter P6",
      emailVerified: true,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Phase 6 Studio",
      slug: workspaceSlug,
      status: "active",
      setupFeeStatus: "paid",
    });

    await dbHandle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "P6 Client",
    });

    const signUpRole = async (
      email: string,
      name: string,
      role: "agency_owner" | "editor" | "scriptwriter" | "client_reviewer",
    ) => {
      const invId = generateId();
      await dbHandle.db.insert(invitations).values({
        id: invId,
        workspaceId,
        email,
        role,
        inviterId: inviterUserId,
        clientId: role === "client_reviewer" ? clientId : null,
        status: "pending",
        expiresAt: new Date(Date.now() + 3600_000),
      });

      const cookies = (
        await signUpInvited(app, dbHandle.db, mailbox, {
          email,
          password,
          name,
          invitationId: invId,
          workspaceId,
          headers: { host: `${workspaceSlug}.localhost:4000` },
        })
      ).cookie;
      const [u] = await dbHandle.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      await dbHandle.db.insert(workspaceMembers).values({
        id: generateId(),
        workspaceId,
        userId: u!.id,
        role,
        clientId: role === "client_reviewer" ? clientId : null,
      });
      return { cookies, userId: u!.id };
    };

    ownerCookies = (await signUpRole(ownerEmail, "Owner P6", "agency_owner")).cookies;
    editorCookies = (await signUpRole(editorEmail, "Editor P6", "editor")).cookies;
    scriptCookies = (await signUpRole(scriptEmail, "Script P6", "scriptwriter")).cookies;
    clientCookies = (await signUpRole(clientEmail, "Client P6", "client_reviewer")).cookies;
  });

  afterAll(async () => {
    const testUsers = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [ownerEmail, editorEmail, scriptEmail, clientEmail]));
    const userIds = testUsers.map((u) => u.id);
    if (userIds.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, userIds));
      await dbHandle.db.delete(users).where(inArray(users.id, userIds));
    }
    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await dbHandle.db.delete(users).where(eq(users.id, inviterUserId));
    await app.close();
    await redis.quit().catch(() => undefined);
    await dbHandle.pool.end().catch(() => undefined);
  });

  it("issues single-use cross-host auth handoff tokens and sets host-only cookies", async () => {
    const handoffRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff",
      headers: { host: "localhost:4000", cookie: editorCookies },
      payload: { targetSlug: workspaceSlug, redirectPath: "/" },
    });
    expect(handoffRes.statusCode).toBe(200);
    const { token } = handoffRes.json() as { token: string };
    expect(token.length).toBeGreaterThan(10);

    const consumeRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff/consume",
      headers: { host: `${workspaceSlug}.localhost:4000`, origin: "http://localhost:3000", "content-type": "application/x-www-form-urlencoded" },
      payload: `token=${encodeURIComponent(token)}`,
    });
    expect(consumeRes.statusCode, consumeRes.body).toBe(303);
    const setCookies = consumeRes.headers["set-cookie"];
    expect(setCookies).toBeDefined();
    const rawCookieStr = Array.isArray(setCookies) ? setCookies.join(";") : String(setCookies);
    expect(rawCookieStr).not.toContain("Domain=");

    const replayRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff/consume",
      headers: { host: `${workspaceSlug}.localhost:4000`, origin: "http://localhost:3000", "content-type": "application/x-www-form-urlencoded" },
      payload: `token=${encodeURIComponent(token)}`,
    });
    expect(replayRes.statusCode).toBe(401);
  });

  it("a handoff token consumed twice at once signs in only once", async () => {
    const handoffRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff",
      headers: { host: "localhost:4000", cookie: editorCookies },
      payload: { targetSlug: workspaceSlug, redirectPath: "/" },
    });
    const { token } = handoffRes.json() as { token: string };
    const consume = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/handoff/consume",
        headers: { host: `${workspaceSlug}.localhost:4000`, origin: "http://localhost:3000", "content-type": "application/x-www-form-urlencoded" },
        payload: `token=${encodeURIComponent(token)}`,
      });
    const results = await Promise.all([consume(), consume(), consume()]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([303, 401, 401]);
  });

  it("enforces Discord-like chat RBAC across channels, reactions, edits, deletes, and pins", async () => {
    // Editor cannot create channels
    const edChan = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/channels",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
      payload: { kind: "workspace", name: "editor-illegal" },
    });
    expect(edChan.statusCode).toBe(403);

    // Owner creates channel
    const owChan = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/channels",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
      payload: { kind: "workspace", name: "edits-feedback" },
    });
    expect(owChan.statusCode).toBe(201);
    const channelId = (owChan.json() as { channel: { id: string } }).channel.id;

    // Editor sends a message
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/channels/${channelId}/messages`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
      payload: { body: "First cut ready" },
    });
    expect(msgRes.statusCode).toBe(201);
    const msgId = (msgRes.json() as { message: { id: string } }).message.id;

    // Editor cannot pin
    const edPin = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/messages/${msgId}/pin`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
      payload: { pinned: true },
    });
    expect(edPin.statusCode).toBe(403);

    // Owner can pin
    const owPin = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/messages/${msgId}/pin`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
      payload: { pinned: true },
    });
    expect(owPin.statusCode).toBe(200);

    // Scriptwriter cannot edit or delete Editor's message
    const scEdit = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/messages/${msgId}`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
      payload: { body: "Hijack" },
    });
    expect(scEdit.statusCode).toBe(403);

    const scDel = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/messages/${msgId}`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
    });
    expect(scDel.statusCode).toBe(403);

    // Scriptwriter can react
    const reactRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/messages/${msgId}/reactions`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
      payload: { emoji: "🔥" },
    });
    expect(reactRes.statusCode).toBe(200);
    expect((reactRes.json() as { added: boolean }).added).toBe(true);
  });

  it("enforces Phase 6 script visibility, RBAC 403s, versions, and idempotent Idea -> Project conversion", async () => {
    // Client cannot access scripts
    const clientList = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/scripts",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: clientCookies },
    });
    expect(clientList.statusCode).toBe(403);

    // Editor cannot create a script
    const edCreate = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/scripts",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
      payload: { title: "Illegal editor script", visibility: "workspace" },
    });
    expect(edCreate.statusCode).toBe(403);

    // Scriptwriter creates a restricted script
    const scCreate = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/scripts",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
      payload: {
        title: "Launch Film Idea",
        visibility: "restricted",
        plainText: "# Intro Hook\n# Main Story",
      },
    });
    expect(scCreate.statusCode).toBe(201);
    const scriptId = (scCreate.json() as { script: { id: string } }).script.id;

    // Editor cannot view restricted script created by Scriptwriter
    const edGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/scripts/${scriptId}`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
    });
    expect(edGet.statusCode).toBe(404);

    // Scriptwriter creates version snapshot, but cannot approve or convert
    const verRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/scripts/${scriptId}/versions`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
      payload: { label: "Draft 1", reason: "manual" },
    });
    expect(verRes.statusCode).toBe(201);

    const scApprove = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/scripts/${scriptId}/approve`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
      payload: { decision: "approved" },
    });
    expect(scApprove.statusCode).toBe(403);

    const scConvert = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/scripts/${scriptId}/convert-to-project`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: scriptCookies },
      payload: { idempotencyKey: `idem-sc-${runTag}` },
    });
    expect(scConvert.statusCode).toBe(403);

    // Owner approves and converts idempotently
    const owApprove = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/scripts/${scriptId}/approve`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
      payload: { decision: "approved" },
    });
    expect(owApprove.statusCode).toBe(200);

    const idemKey = `idem-ow-${runTag}`;
    const conv1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/scripts/${scriptId}/convert-to-project`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
      payload: {
        idempotencyKey: idemKey,
        sectionTitles: ["Intro Hook", "Main Story"],
      },
    });
    expect(conv1.statusCode).toBe(201);
    const proj1 = (conv1.json() as { project: { id: string }; tasksCreated: number });
    expect(proj1.tasksCreated).toBe(2);

    const conv2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/scripts/${scriptId}/convert-to-project`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
      payload: {
        idempotencyKey: idemKey,
        sectionTitles: ["Intro Hook", "Main Story"],
      },
    });
    expect(conv2.statusCode).toBe(200);
    expect((conv2.json() as { project: { id: string } }).project.id).toBe(proj1.project.id);

    // A8: the script itself is the idempotency record, so a retry with another key
    // returns the same project instead of making a second one.
    const convert = (key: string) =>
      app.inject({
        method: "POST",
        url: `/api/v1/workspace/scripts/${scriptId}/convert-to-project`,
        headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
        payload: { idempotencyKey: key, sectionTitles: ["Intro Hook", "Main Story"] },
      });
    const conv3 = await convert(`idem-other-${runTag}`);
    expect(conv3.statusCode).toBe(200);
    expect(conv3.json()).toMatchObject({ project: { id: proj1.project.id }, tasksCreated: 2 });

    // Once its project is gone the script converts again; two converts at once make one project.
    await dbHandle.db.delete(projects).where(eq(projects.id, proj1.project.id));
    const raced = await Promise.all([convert(`idem-race-a-${runTag}`), convert(`idem-race-b-${runTag}`)]);
    expect(raced.map((res) => res.statusCode).sort()).toEqual([200, 201]);
    const racedIds = raced.map((res) => (res.json() as { project: { id: string } }).project.id);
    expect(racedIds[0]).toBe(racedIds[1]);
    await dbHandle.db.delete(projects).where(eq(projects.id, racedIds[0]!));
  });
});
