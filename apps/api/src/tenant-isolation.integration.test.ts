import { createAuth } from "@repo/auth";
import {
  createDb,
  eq,
  guideReads,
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";

/**
 * Signed in as the owner of workspace A, every id belonging to workspace B must
 * behave as if it did not exist (ARCHITECTURE §5.3). Covers the A2.2a routes.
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
