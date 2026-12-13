import { createAuth } from "@repo/auth";
import {
  channels,
  clientProjectAccess,
  clients,
  createDb,
  editorCompensationProfiles,
  editorLedgerEntries,
  payoutRequests,
  uploadReservations,
  workspaceInvoices,
  eq,
  guideReads,
  invitations,
  messageReactions,
  messages,
  notifications,
  scriptComments,
  scripts,
  shareLinks,
  videoApprovals,
  videoComments,
  videoVersions,
  projectFolders,
  projects,
  resetDatabase,
  studioGuides,
  tasks,
  users,
  videoAssets,
  workflowStatuses,
  workspaceMembers,
  workspaceResources,
  workspaces,
  type DbClientHandle,
} from "@repo/db/testing";
import type { FastifyInstance, InjectOptions } from "fastify";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { loadMediaRows } from "./scripts/purge-orphans.js";

/**
 * Signed in as the owner of workspace A, every id belonging to workspace B must
 * behave as if it did not exist (ARCHITECTURE §5.3). Covers the A2.2 routes.
 */
const serverUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
const testDbName = `codec_tenant_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const testDbUrl = (() => {
  const url = new URL(serverUrl);
  url.pathname = `/${testDbName}`;
  return url.toString();
})();

const domainConfig: DomainConfig = {
  nodeEnv: "test",
  rootDomain: "localhost",
  appDomain: "localhost",
  apiDomain: "localhost",
  realtimeDomain: "localhost",
  appUrl: "http://localhost:3000",
  apiUrl: "http://localhost:4000",
};

const PASSWORD = "TenantIsolation!2026";
/** Every name seeded into workspace B contains this, so leaks are easy to spot. */
const B_MARK = "Borealis";

const admin = createDb(serverUrl, { max: 1 });
let handle: DbClientHandle;
let app: FastifyInstance;
let cookie = "";

async function seedWorkspace(ws: "a" | "b", mark: string, userId: string) {
  const { db } = handle;
  await db.insert(workspaces).values({ id: ws, name: mark, slug: `studio-${ws}` });
  await db
    .insert(workspaceMembers)
    .values({ id: `member-${ws}`, workspaceId: ws, userId, role: "agency_owner" });
  await db.insert(projects).values({ id: `project-${ws}`, workspaceId: ws, name: `${mark} film` });
  await db.insert(workflowStatuses).values({
    id: `status-${ws}`,
    workspaceId: ws,
    label: `${mark} backlog`,
    systemCategory: "backlog",
    isDefault: true,
  });
  await db.insert(tasks).values({
    id: `task-${ws}`,
    workspaceId: ws,
    projectId: `project-${ws}`,
    statusId: `status-${ws}`,
    assigneeId: userId,
    title: `${mark} rough cut`,
  });
  await db
    .insert(projectFolders)
    .values({ id: `folder-${ws}`, workspaceId: ws, projectId: `project-${ws}`, name: `${mark} raw` });
  await db.insert(videoAssets).values({
    id: `asset-${ws}`,
    workspaceId: ws,
    projectId: `project-${ws}`,
    title: `${mark} teaser`,
  });
  await db
    .insert(studioGuides)
    .values({ id: `guide-${ws}`, workspaceId: ws, title: `${mark} style guide` });
  await db.insert(workspaceResources).values({
    id: `resource-${ws}`,
    workspaceId: ws,
    title: `${mark} LUT pack`,
    fileName: "luts.zip",
    url: "https://files.starship.test/luts.zip",
  });
  await db.insert(clients).values({ id: `client-${ws}`, workspaceId: ws, name: `${mark} client` });
  await db.insert(videoVersions).values({
    id: `version-${ws}`,
    workspaceId: ws,
    assetId: `asset-${ws}`,
    versionNumber: 1,
    originalObjectKey: `${ws}/cut.mp4`,
    isClientVisible: true,
  });
  await db.insert(videoComments).values(
    (["client", "internal"] as const).map((visibility) => ({
      id: `comment-${ws}-${visibility}`,
      workspaceId: ws,
      versionId: `version-${ws}`,
      body: `${mark} note`,
      visibility,
    })),
  );
  await db.insert(scripts).values({ id: `script-${ws}`, workspaceId: ws, title: `${mark} script` });
  await db
    .insert(channels)
    .values({ id: `channel-${ws}`, workspaceId: ws, kind: "workspace", name: `${mark} general` });
  await db.insert(messages).values({
    id: `message-${ws}`,
    workspaceId: ws,
    channelId: `channel-${ws}`,
    authorUserId: userId,
    body: `${mark} hello`,
  });
  await db.insert(shareLinks).values({
    id: `link-${ws}`,
    workspaceId: ws,
    tokenHash: createHash("sha256").update(`token-${ws}`).digest("hex"),
    scope: "video",
    mode: "review",
    assetId: `asset-${ws}`,
    canComment: true,
  });
  await db.insert(invitations).values({
    id: `invite-${ws}`,
    workspaceId: ws,
    email: `invitee@${ws}.test`,
    role: "editor",
    inviterId: userId,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  await db.insert(notifications).values({
    id: `notification-${ws}`,
    workspaceId: ws,
    userId,
    type: "task_assigned",
    title: `${mark} task`,
    body: `${mark} body`,
  });
  await db.insert(editorCompensationProfiles).values({ id: `profile-${ws}`, workspaceId: ws, userId });
  await db.insert(editorLedgerEntries).values({
    id: `entry-${ws}`,
    workspaceId: ws,
    editorUserId: userId,
    entryType: "tip",
    amountCents: 500,
    note: `${mark} tip`,
  });
  await db.insert(payoutRequests).values({
    id: `payout-${ws}`,
    workspaceId: ws,
    editorUserId: userId,
    amountCents: 100,
    payoutMethod: "bank_transfer",
    payoutDetails: `${mark} account`,
  });
  await db.insert(workspaceInvoices).values({
    id: `invoice-${ws}`,
    workspaceId: ws,
    amountCents: 1000,
    dueAt: new Date(Date.now() + 86_400_000),
  });
  await db.insert(uploadReservations).values({
    id: `reservation-${ws}`,
    workspaceId: ws,
    createdById: userId,
    assetId: `asset-${ws}`,
    versionId: `version-${ws}`,
    uploadId: `upload-${ws}`,
    objectKey: `${ws}/uploading.mp4`,
    reservedBytes: 1,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}

/** Every row of workspace B that these routes could read or write. */
async function snapshotB() {
  const { db } = handle;
  return Promise.all(
    [
      projects,
      tasks,
      workflowStatuses,
      projectFolders,
      videoAssets,
      studioGuides,
      workspaceResources,
      workspaceMembers,
      guideReads,
      clients,
      videoVersions,
      videoComments,
      videoApprovals,
      scripts,
      scriptComments,
      channels,
      messages,
      messageReactions,
      shareLinks,
      invitations,
      notifications,
      editorCompensationProfiles,
      editorLedgerEntries,
      payoutRequests,
      workspaceInvoices,
    ].map((table) => db.select().from(table).where(eq(table.workspaceId, "b"))),
  );
}

beforeAll(async () => {
  await admin.pool.query(`CREATE DATABASE "${testDbName}"`);
  await resetDatabase(testDbUrl);
  handle = createDb(testDbUrl);

  const auth = createAuth({
    db: handle.db,
    secret: "tenant-isolation-test-secret-0123456789",
    baseURL: "http://localhost:4000",
    appURL: "http://localhost:3000",
    rootDomain: "localhost",
    nodeEnv: "test",
    rateLimitEnabled: false,
    allowPublicSignUp: true,
    requireEmailVerification: false,
    sendEmail: async () => undefined,
  });
  app = await buildApiServer({
    db: handle.db,
    auth,
    domainConfig,
    sendEmail: async () => undefined,
    rateLimitMax: 1000,
    allowPublicSignUp: true,
  });
  await app.ready();

  const signUp = async (name: string, email: string) =>
    (await auth.api.signUpEmail({ body: { name, email, password: PASSWORD } })).user.id;
  const ownerA = await signUp("Maya Okafor", "maya@starship.test");
  const ownerB = await signUp(`${B_MARK} Owner`, "owner@borealis.test");
  await handle.db.update(users).set({ emailVerified: true });
  await seedWorkspace("a", "Aurora", ownerA);
  await seedWorkspace("b", B_MARK, ownerB);

  const signIn = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: "http://localhost:3000" },
    payload: { email: "maya@starship.test", password: PASSWORD },
  });
  cookie = [signIn.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
}, 60_000);

afterAll(async () => {
  await app?.close();
  await handle?.close();
  await admin.pool.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
  await admin.close();
});

function asOwnerA(method: InjectOptions["method"], url: string, payload?: object) {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { cookie, "x-workspace-slug": "studio-a" },
    ...(payload ? { payload } : {}),
  });
}

describe("cross-tenant access", () => {
  const cases: [InjectOptions["method"], string, object?][] = [
    ["GET", "/projects/project-b"],
    ["PATCH", "/projects/project-b", { name: "Taken" }],
    ["POST", "/projects", { name: "Linked", clientId: "client-b" }],
    ["DELETE", "/projects/project-b"],
    ["POST", "/projects/project-b/claim"],
    ["GET", "/projects/project-b/folders"],
    ["POST", "/projects/project-b/folders", { name: "Taken" }],
    ["DELETE", "/projects/project-b/folders/folder-b"],
    ["DELETE", "/projects/project-a/folders/folder-b"],
    ["PATCH", "/videos/assets/asset-b", { title: "Taken" }],
    ["GET", "/projects/project-b/members"],
    ["PUT", "/projects/project-b/member-assignments", { memberId: "member-a", assigned: true }],
    ["PUT", "/projects/project-a/member-assignments", { memberId: "member-b", assigned: true }],
    ["PUT", "/projects/project-b/client-access", { memberId: "member-a", granted: true }],
    ["PUT", "/projects/project-a/client-access", { memberId: "member-b", granted: true }],
    ["PATCH", "/workflow-statuses/status-b", { label: "Taken" }],
    ["PATCH", "/guides/guide-b", { title: "Taken" }],
    ["POST", "/guides/guide-b/read"],
    ["DELETE", "/library/resource-b"],
    ["POST", "/tasks", { projectId: "project-b", title: "Planted" }],
    ["POST", "/tasks", { projectId: "project-a", statusId: "status-b", title: "Planted" }],
    ["PATCH", "/tasks/task-b", { title: "Taken" }],
    ["PATCH", "/tasks/task-a", { statusId: "status-b" }],
    ["POST", "/tasks/task-b/move", { statusId: "status-a" }],
    ["POST", "/tasks/task-a/move", { statusId: "status-b" }],
    ["DELETE", "/tasks/task-b"],
    ["GET", "/projects/project-b/videos"],
    ["GET", "/videos/versions/version-b"],
    ["GET", "/videos/versions/version-b/comments"],
    ["POST", "/videos/versions/version-b/comments", { body: "Taken", timestampMs: 0, frameNumber: 0 }],
    ["POST", "/videos/versions/version-b/review", { decision: "approved" }],
    ["PATCH", "/videos/versions/version-b/visibility", { isClientVisible: false }],
    ["DELETE", "/videos/assets/asset-b"],
    ["DELETE", "/videos/versions/version-b"],
    [
      "POST",
      "/videos/versions/version-a/comments",
      { body: "Taken", timestampMs: 0, frameNumber: 0, parentId: "comment-b-client" },
    ],
    ["POST", "/share-links", { scope: "video", mode: "review", assetId: "asset-b" }],
    ["POST", "/share-links", { scope: "folder", mode: "review", projectId: "project-b" }],
    ["DELETE", "/share-links/link-b"],
    ["POST", "/scripts", { title: "Planted", projectId: "project-b" }],
    ["GET", "/scripts/script-b"],
    ["PATCH", "/scripts/script-b", { title: "Taken" }],
    ["PATCH", "/scripts/script-a", { projectId: "project-b" }],
    ["GET", "/channels/channel-b/messages"],
    ["POST", "/channels/channel-b/messages", { body: "Taken" }],
    ["PATCH", "/messages/message-b", { body: "Taken" }],
    ["DELETE", "/messages/message-b"],
    ["POST", "/messages/message-b/reactions", { emoji: "+1" }],
    ["DELETE", "/invitations/invite-b"],
    ["PATCH", "/members/member-b/role", { role: "editor" }],
    ["DELETE", "/members/member-b"],
    ["PUT", "/members/member-b/client-access", { projectIds: [] }],
    ["POST", "/notifications/notification-b/read"],
    ["PATCH", "/payouts/requests/payout-b", { status: "approved" }],
  ];

  it.each(cases)("%s %s returns 404 and leaves workspace B unchanged", async (method, url, body) => {
    const before = await snapshotB();
    const response = await asOwnerA(method, url, body);
    expect(response.statusCode, response.body).toBe(404);
    expect(await snapshotB()).toEqual(before);
  });

  it("refuses a user from another workspace as assignee", async () => {
    const [owner] = await handle.db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.id, "member-b"));
    const response = await asOwnerA("POST", "/tasks", {
      projectId: "project-a",
      title: "Planted",
      assigneeId: owner!.userId,
    });
    expect(response.statusCode, response.body).toBe(404);
  });

  it.each([
    "/projects",
    "/tasks",
    "/tasks?projectId=project-b",
    "/tasks/kanban",
    "/tasks/kanban?projectId=project-b",
    "/tasks/export.csv?projectId=project-b",
    "/workload",
    "/workload/export.csv",
    `/search?q=${B_MARK}`,
    "/workflow-statuses",
    "/custom-fields",
    "/dashboard/layout",
    "/guides",
    "/library",
    "/share-links",
    "/scripts",
    "/channels",
    "/members",
    "/clients",
    "/invitations",
    "/notifications",
    "/activity",
    "/audit-logs",
    "/billing",
    "/payouts/summary",
  ])("GET %s returns nothing from workspace B", async (url) => {
    const response = await asOwnerA("GET", url);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toMatch(new RegExp(`${B_MARK}|-b"|-b,`));
  });

  it("still serves the owner their own workspace", async () => {
    expect((await asOwnerA("GET", "/projects/project-a")).statusCode).toBe(200);
    expect((await asOwnerA("GET", "/projects/project-a/folders")).statusCode).toBe(200);
    expect((await asOwnerA("POST", "/guides/guide-a/read")).statusCode).toBe(200);
    expect((await asOwnerA("DELETE", "/library/resource-a")).statusCode).toBe(200);
    const search = await asOwnerA("GET", "/search?q=Aurora");
    expect(search.body).toContain("Aurora film");
  });
});

describe("references to things that are gone or hidden", () => {
  const comment = { body: "Trim the intro", timestampMs: 0, frameNumber: 0 };

  it("lets a guest reply to a client comment but not to an internal or foreign one", async () => {
    await handle.db
      .update(videoAssets)
      .set({ isClientVisible: true })
      .where(eq(videoAssets.id, "asset-a"));
    const guest = await app.inject({
      method: "POST",
      url: "/api/v1/share/token-a/guest",
      payload: { name: "Sam", email: "sam@client.test" },
    });
    const reply = (parentId: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/share/token-a/versions/version-a/comments",
        headers: { cookie: String(guest.headers["set-cookie"]).split(";")[0]! },
        payload: { ...comment, parentId },
      });
    for (const parentId of ["comment-a-internal", "comment-b-client", "missing"]) {
      const response = await reply(parentId);
      expect(response.statusCode, response.body).toBe(404);
      expect(response.body).toContain("COMMENT_NOT_FOUND");
    }
    expect((await reply("comment-a-client")).statusCode).toBe(201);
  });

  it("accepts an invitation whose project has since been deleted", async () => {
    await handle.db.insert(projects).values({ id: "kept", workspaceId: "a", name: "Kept" });
    await handle.db.insert(invitations).values({
      id: "invite-reviewer",
      workspaceId: "a",
      email: "rae@client.test",
      role: "client_reviewer",
      clientId: "client-a",
      projectIds: ["deleted-project", "project-b", "kept"],
      inviterId: (await handle.db.select().from(users).where(eq(users.email, "maya@starship.test")))[0]!.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const headers: Record<string, string> = { origin: "http://localhost:3000" };
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers,
      payload: { name: "Rae", email: "rae@client.test", password: PASSWORD },
    });
    headers.cookie = [signUp.headers["set-cookie"] ?? []]
      .flat()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    await handle.db.update(users).set({ emailVerified: true }).where(eq(users.email, "rae@client.test"));

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/invitations/invite-reviewer/accept",
      headers,
    });
    expect(response.statusCode, response.body).toBe(200);
    const access = await handle.db.select().from(clientProjectAccess);
    expect(access.map((row) => row.projectId)).toEqual(["kept"]);
  });
});

describe("billing, payouts and platform routes", () => {
  async function expectUnchanged(run: () => ReturnType<typeof asOwnerA>, status: number) {
    const before = await snapshotB();
    const response = await run();
    expect(response.statusCode, response.body).toBe(status);
    expect(await snapshotB()).toEqual(before);
  }

  const userIdOf = async (memberId: string) =>
    (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, memberId)))[0]!
      .userId;

  it("refuses payout writes that name another workspace's people or work", async () => {
    const theirs = await userIdOf("member-b");
    const mine = await userIdOf("member-a");
    await expectUnchanged(
      () => asOwnerA("PUT", `/payouts/profiles/${theirs}`, { rateMode: "per_approved_task", rateCents: 1, currency: "USD" }),
      404,
    );
    const entry = { editorUserId: mine, entryType: "tip", amountCents: 100, currency: "USD", note: "Thanks" };
    for (const override of [{ editorUserId: theirs }, { projectId: "project-b" }, { taskId: "task-b" }]) {
      await expectUnchanged(() => asOwnerA("POST", "/payouts/ledger", { ...entry, ...override }), 404);
    }
  });

  it.each(["invoice.paid", "invoice.payment_failed"])(
    "does not apply %s to another workspace's invoice",
    async (eventType) => {
      await expectUnchanged(
        () =>
          app.inject({
            method: "POST",
            url: "/api/v1/webhooks/billing/manual",
            payload: { eventId: `evt-${eventType}`, eventType, workspaceId: "a", invoiceId: "invoice-b" },
          }),
        404,
      );
    },
  );

  it("does not hand a session to a workspace the person is not in", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/handoff",
      headers: { cookie },
      payload: { targetSlug: "studio-b" },
    });
    expect(response.statusCode, response.body).toBe(403);
  });

  it("keeps platform routes to platform admins, who see metadata and counts", async () => {
    const platform = (headers: Record<string, string>) =>
      app.inject({ method: "GET", url: "/api/v1/platform/workspaces", headers });
    expect((await platform({ cookie })).statusCode).toBe(403);

    await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test"));
    const listed = await platform({ cookie });
    expect(listed.statusCode, listed.body).toBe(200);
    const rows = (listed.json() as { workspaces: { id: string; memberCount: number; pendingInvitationCount: number }[] })
      .workspaces;
    expect(rows.find((row) => row.id === "b")).toMatchObject({ memberCount: 1, pendingInvitationCount: 1 });

    for (const [path, payload] of [
      ["status", { status: "read_only" }],
      ["settings", { payoutsEnabled: true }],
    ] as const) {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/platform/workspaces/missing/${path}`,
        headers: { cookie },
        payload,
      });
      expect(response.statusCode, response.body).toBe(404);
    }

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces",
      headers: { cookie },
      payload: { name: "Cirrus", slug: "cirrus", ownerEmail: "owner@cirrus.test", ownerName: "Kit" },
    });
    expect(created.statusCode, created.body).toBe(201);
    await handle.db.update(users).set({ isPlatformAdmin: false }).where(eq(users.email, "maya@starship.test"));
  });
});

describe("orphan purge references", () => {
  it("collects the media of every workspace, so none of it is deleted", async () => {
    const { versions, reservationKeys } = await loadMediaRows(handle.db);
    expect(versions.map((v) => v.id).sort()).toEqual(["version-a", "version-b"]);
    expect(reservationKeys.sort()).toEqual(["a/uploading.mp4", "b/uploading.mp4"]);
  });
});
