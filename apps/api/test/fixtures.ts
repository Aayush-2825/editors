/**
 * Two seeded workspaces on a throwaway database, with the API signed in as the
 * owner of workspace A. Used by the tenant isolation and fuzz suites.
 */
import { createAuth } from "@repo/auth";
import {
  channels,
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
  scriptVersions,
} from "@repo/db/testing";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import type { StorageClient } from "@repo/storage";
import { createHash } from "node:crypto";
import { buildApiServer } from "../src/app.js";
import type { DomainConfig } from "../src/lib/domain.js";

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

export const PASSWORD = "TenantIsolation!2026";
/** Every name seeded into workspace B contains this, so leaks are easy to spot. */
export const B_MARK = "Borealis";

let admin: DbClientHandle;
export let handle: DbClientHandle;
export let app: FastifyInstance;
export let cookie = "";
/** Every route the server registered, for the fuzz suite. */
export const routes: { method: string; url: string }[] = [];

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
  await db.insert(scriptVersions).values({
    id: `script-version-${ws}`,
    workspaceId: ws,
    scriptId: `script-${ws}`,
    versionNumber: 1,
    label: `${mark} draft`,
  });
  await db.insert(scriptComments).values({
    id: `script-comment-${ws}`,
    workspaceId: ws,
    scriptId: `script-${ws}`,
    blockId: "intro",
    authorUserId: userId,
    body: `${mark} line note`,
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
export async function snapshotB() {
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
      scriptVersions,
      uploadReservations,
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

/** Storage is configured, but no cross-tenant request may get as far as using it. */
const unreachableStorage = new Proxy({} as StorageClient, {
  get: (_target, property) =>
    property === "then"
      ? undefined
      : () => {
          throw new Error(`storage.${String(property)} was reached`);
        },
});

export async function startHarness() {
  admin = createDb(serverUrl, { max: 1 });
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
    storage: unreachableStorage,
    onRoute: ({ method, url }) => {
      for (const verb of [method].flat()) routes.push({ method: verb, url });
    },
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
}

export async function stopHarness() {
  await app?.close();
  await handle?.close();
  await admin.pool.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
  await admin.close();
}

export function asOwnerA(
  method: InjectOptions["method"],
  url: string,
  payload?: object,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { cookie, "x-workspace-slug": "studio-a" },
    ...(payload ? { payload } : {}),
  });
}
