/**
 * Two seeded workspaces on a throwaway database, with the API signed in as the
 * owner of workspace A. Used by the tenant isolation and fuzz suites.
 */
import { createAuth, type CreateAuthOptions } from "@repo/auth";
import { signBillingWebhook } from "@repo/billing";
import {
  channels,
  clients,
  comments,
  deliverables,
  editorCompensationProfiles,
  editorLedgerEntries,
  payoutRequests,
  projectAccessRequests,
  projectFiles,
  uploadReservations,
  uploadSessions,
  workspaceInvoices,
  billingPaymentAttempts,
  billingReceipts,
  workspaceBillingProfiles,
  workspaceInvoiceLines,
  eq,
  guestIdentities,
  guestSessions,
  guideReads,
  invitations,
  messageReactions,
  messages,
  notifications,
  projectFileMedia,
  rawAssignments,
  rawFolders,
  scriptComments,
  scripts,
  shareLinks,
  storyboardFrames,
  storyboardImages,
  storyboardExports,
  storyboards,
  canvases,
  canvasItems,
  canvasEdges,
  canvasPublications,
  canvasShapes,
  storyboardVersions,
  projectContainers,
  projectFolders,
  projects,
  studioGuides,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaceResources,
  workspaces,
  type DbClientHandle,
  scriptVersions,
  createTestDatabase,
  type TestDatabase,
} from "@repo/db/testing";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import type { StorageClient } from "@repo/storage";
import { createHash } from "node:crypto";
import type { Redis } from "ioredis";
import { buildApiServer, type BuildApiServerDeps } from "../src/app.js";
import { testProviders } from "./providers.js";
import { createMailbox, signUpInvited, type InvitedUser, type InvitedUserInput } from "./invited-user.js";
import type { DomainConfig } from "../src/lib/domain.js";
import type { LiveScripts } from "../src/lib/live-scripts.js";
import type { GuestCodeMail } from "../src/services/email-queue.js";


export const domainConfig: DomainConfig = {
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

let database: TestDatabase;
/** The table owner's connection, for a test that has to change the schema (a trigger). */
export const ownerPool = () => database.migrator.pool;
export const UPLOAD_A = "00000000-0000-4000-8000-0000000000a1";
export const UPLOAD_B = "00000000-0000-4000-8000-0000000000b1";
export const FILE_A = "00000000-0000-4000-8000-0000000000f1";
export const FILE_B = "00000000-0000-4000-8000-0000000000f2";
export const ACCESS_A = "00000000-0000-4000-8000-0000000000c1";
export const ACCESS_B = "00000000-0000-4000-8000-0000000000c2";
/** An empty container under "No client", in each workspace. */
export const BOARD_A = "00000000-0000-4000-8000-0000000000e1";
export const BOARD_B = "00000000-0000-4000-8000-0000000000e2";
export const FRAME_A = "00000000-0000-4000-8000-0000000000e3";
export const FRAME_B = "00000000-0000-4000-8000-0000000000e4";
export const BOARD_VERSION_A = "00000000-0000-4000-8000-0000000000e7";
export const BOARD_VERSION_B = "00000000-0000-4000-8000-0000000000e8";
export const EXPORT_A = "00000000-0000-4000-8000-0000000000e9";
export const CARD_A = "00000000-0000-4000-8000-0000000000c1";
export const CARD_B = "00000000-0000-4000-8000-0000000000c2";
export const SHAPE_A = "00000000-0000-4000-8000-0000000000e1";
export const SHAPE_B = "00000000-0000-4000-8000-0000000000e2";
export const EDGE_A = "00000000-0000-4000-8000-0000000000c3";
export const EDGE_B = "00000000-0000-4000-8000-0000000000c4";
export const PUBLICATION_A = "00000000-0000-4000-8000-0000000000c5";
export const PUBLICATION_B = "00000000-0000-4000-8000-0000000000c6";
export const EXPORT_B = "00000000-0000-4000-8000-0000000000ea";
export const IMAGE_A = "00000000-0000-4000-8000-0000000000e5";
export const IMAGE_B = "00000000-0000-4000-8000-0000000000e6";
export const CONTAINER_A = "00000000-0000-4000-8000-0000000000d1";
export const CONTAINER_B = "00000000-0000-4000-8000-0000000000d2";
/** An empty folder at the raw root of `project-a` and of `project-b`. */
export const RAW_FOLDER_A = "00000000-0000-4000-8000-0000000000e1";
export const RAW_FOLDER_B = "00000000-0000-4000-8000-0000000000e2";
export let handle: DbClientHandle;
export let app: FastifyInstance;
export let cookie = "";
/** The codes mailed to guests, which are nowhere else. */
export const guestCodes: GuestCodeMail[] = [];
/** What hands them over; a test may break it. */
export const guestMail = { send: async (mail: GuestCodeMail): Promise<void> => void guestCodes.push(mail) };
/** What the served auth has sent (verification links and the rest). */
export let mailbox = createMailbox();

/**
 * A new account in the harness, made through an invitation (see
 * `invited-user.ts`). Workspace "a" and the editor role unless given.
 */
export function inviteUser(
  input: Omit<InvitedUserInput, "workspaceId" | "password"> & { workspaceId?: string; password?: string },
): Promise<InvitedUser> {
  return signUpInvited(app, handle.db, mailbox, { workspaceId: "a", password: PASSWORD, ...input });
}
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
    .insert(projectContainers)
    .values({ id: ws === "a" ? CONTAINER_A : CONTAINER_B, workspaceId: ws, depth: 1, name: `${mark} container` });
  await db
    .insert(projectFolders)
    .values({ id: `folder-${ws}`, workspaceId: ws, projectId: `project-${ws}`, name: `${mark} raw` });
  await db
    .insert(rawFolders)
    .values({ id: ws === "a" ? RAW_FOLDER_A : RAW_FOLDER_B, workspaceId: ws, projectId: `project-${ws}`, depth: 1, name: `${mark} footage` });
  await db.insert(deliverables).values({
    id: `asset-${ws}`,
    workspaceId: ws,
    projectId: `project-${ws}`,
    name: `${mark} teaser`,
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
  await db.insert(versions).values({
    id: `version-${ws}`,
    workspaceId: ws,
    deliverableId: `asset-${ws}`,
    versionNumber: 1,
    originalKey: `${ws}/cut.mp4`,
    uploadedBy: userId,
    isClientVisible: true,
  });
  await db.insert(projectFiles).values({
    id: ws === "a" ? FILE_A : FILE_B,
    workspaceId: ws,
    projectId: `project-${ws}`,
    name: `${mark} brief.pdf`,
    kind: "doc",
    // Zero bytes: billing and quota suites expect an unmetered fixture workspace.
    mimeType: "application/pdf",
    sizeBytes: 0,
    objectKey: `workspaces/${ws}/uploads/${ws === "a" ? UPLOAD_A : UPLOAD_B}/original`,
    uploadedBy: userId,
  });
  await db
    .insert(projectAccessRequests)
    .values({ id: ws === "a" ? ACCESS_A : ACCESS_B, workspaceId: ws, projectId: `project-${ws}`, userId, message: `${mark} please` });
  await db.insert(comments).values(
    (["client", "internal"] as const).map((audience) => ({
      id: `comment-${ws}-${audience}`,
      workspaceId: ws,
      versionId: `version-${ws}`,
      authorUserId: userId,
      body: { type: "doc" },
      plainText: `${mark} note`,
      audience,
    })),
  );
  await db.insert(scripts).values({ id: `script-${ws}`, workspaceId: ws, title: `${mark} script` });
  const board = ws === "a" ? BOARD_A : BOARD_B;
  await db.insert(storyboards).values({ id: board, workspaceId: ws, projectId: `project-${ws}`, title: `${mark} board` });
  await db.insert(storyboardFrames).values({ id: ws === "a" ? FRAME_A : FRAME_B, workspaceId: ws, storyboardId: board, position: "a0", caption: `${mark} frame` });
  await db.insert(storyboardVersions).values({
    id: ws === "a" ? BOARD_VERSION_A : BOARD_VERSION_B, workspaceId: ws, storyboardId: board, versionNumber: 1, title: `${mark} board`, aspectRatio: "16:9", label: `${mark} draft`, publishedById: userId,
  });
  await db.insert(storyboardExports).values({
    id: ws === "a" ? EXPORT_A : EXPORT_B, workspaceId: ws, storyboardId: board, storyboardVersionId: ws === "a" ? BOARD_VERSION_A : BOARD_VERSION_B, audience: "internal", layout: 4, expiresAt: new Date(Date.now() + 86_400_000),
  });
  const canvas = `00000000-0000-4000-8000-0000000000c${ws === "a" ? 7 : 8}`;
  const [card, other] = [ws === "a" ? CARD_A : CARD_B, `00000000-0000-4000-8000-0000000000c${ws === "a" ? 9 : 0}`];
  await db.insert(canvases).values({ id: canvas, workspaceId: ws, projectId: `project-${ws}` });
  await db.insert(canvasItems).values(
    [card, other].map((id, at) => ({ id, workspaceId: ws, projectId: `project-${ws}`, canvasId: canvas, kind: "note" as const, x: at * 400, y: 0, width: 320, height: 180, stackKey: `a${at}`, noteText: `${mark} note` })),
  );
  await db.insert(canvasEdges).values({ id: ws === "a" ? EDGE_A : EDGE_B, workspaceId: ws, canvasId: canvas, fromItemId: card, toItemId: other, label: `${mark} arrow` });
  await db.insert(canvasShapes).values({ id: ws === "a" ? SHAPE_A : SHAPE_B, workspaceId: ws, canvasId: canvas, kind: "text", color: "ink", strokeWidth: "thin", geometry: { x: 0, y: 0, text: `${mark} drawing` }, z: 0 });
  await db.insert(canvasPublications).values({ id: ws === "a" ? PUBLICATION_A : PUBLICATION_B, workspaceId: ws, projectId: `project-${ws}`, canvasId: canvas, number: 1, publishedById: userId });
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
    scopeType: "deliverable",
    mode: "review",
    deliverableId: `asset-${ws}`,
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
    title: `${mark} draft`,
    label: `${mark} draft`,
  });
  await db.insert(comments).values({
    id: `script-comment-${ws}`,
    workspaceId: ws,
    scriptId: `script-${ws}`,
    scriptBlockId: "intro",
    authorUserId: userId,
    body: {},
    plainText: `${mark} line note`,
    audience: "internal",
  });
  const sessionId = ws === "a" ? UPLOAD_A : UPLOAD_B;
  await db.insert(uploadReservations).values({
    id: sessionId,
    workspaceId: ws,
    createdById: userId,
    objectKey: `workspaces/${ws}/uploads/${sessionId}/original`,
    reservedBytes: 1,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  await db.insert(uploadSessions).values({
    id: sessionId,
    workspaceId: ws,
    userId,
    intent: "new_deliverable",
    newDeliverableName: `${mark} upload`,
    projectId: `project-${ws}`,
    objectKey: `workspaces/${ws}/uploads/${sessionId}/original`,
    sizeBytes: 1,
    reservationId: sessionId,
    fileName: "cut.mp4",
    contentType: "video/mp4",
    partSizeBytes: 33_554_432,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}

/** Without this, two reads of the same rows can differ: the planner may change its scan between them. */
const inOneOrder = <T>(rows: T[]) =>
  rows.map((row) => [JSON.stringify(row), row] as const).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);

/** Every row of one workspace that these routes could read or write. */
export async function snapshot(ws: "a" | "b") {
  const { db } = handle;
  return Promise.all(
    [
      projects,
      projectAccessRequests,
      tasks,
      workflowStatuses,
      projectContainers,
      projectFolders,
      deliverables,
      studioGuides,
      workspaceResources,
      workspaceMembers,
      guideReads,
      clients,
      versions,
      projectFiles,
      comments,
      guestIdentities,
      guestSessions,
      scripts,
      scriptComments,
      scriptVersions,
      canvases,
      canvasItems,
      canvasEdges,
      canvasPublications,
      canvasShapes,
      storyboards,
      storyboardFrames,
      storyboardImages,
      uploadReservations,
      uploadSessions,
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
      workspaceInvoiceLines,
      billingPaymentAttempts,
      billingReceipts,
      workspaceBillingProfiles,
      projectFileMedia,
      rawAssignments,
      rawFolders,
    ].map(async (table) => inOneOrder(await db.select().from(table).where(eq(table.workspaceId, ws)))),
  );
}

export const snapshotB = () => snapshot("b");

/** Storage is configured, but no cross-tenant request may get as far as using it. */
const unreachableStorage = new Proxy({} as StorageClient, {
  get: (_target, property) =>
    property === "then"
      ? undefined
      : () => {
          throw new Error(`storage.${String(property)} was reached`);
        },
});

/** No live server runs here: a script is as it is stored, and its document as blocks is empty. */
const storedScripts: LiveScripts = {
  read: async (scriptId) => {
    const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, scriptId));
    return { yjsState: row!.yjsState ?? "", plainText: row!.plainText, content: [] };
  },
  restore: () => Promise.reject(new Error("no live server runs in this suite")),
  accessChanged: () => Promise.resolve(),
};

export const WEBHOOK_SECRET = "test-billing-webhook-secret";

/** A billing webhook delivery signed as a provider signs it (A9: raw body + timestamp). */
export function signedWebhook(
  provider: string,
  payload: object,
  options: { secret?: string; timestamp?: number; server?: FastifyInstance } = {},
) {
  const body = JSON.stringify(payload);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  return (options.server ?? app).inject({
    method: "POST",
    url: `/api/v1/webhooks/billing/${provider}`,
    headers: {
      "content-type": "application/json",
      "x-billing-timestamp": String(timestamp),
      "x-billing-signature": signBillingWebhook(options.secret ?? WEBHOOK_SECRET, timestamp, body),
    },
    payload: body,
  });
}

/** Vitest reads a hook's parameters as fixtures, so this one takes none. */
export async function startHarness() {
  await startHarnessWith();
}

/** `register` adds throwaway routes before the server is ready. */
export async function startHarnessWith(
  register?: (app: FastifyInstance) => void,
  storage: StorageClient = unreachableStorage,
  redis?: Redis,
  serverOptions: Partial<BuildApiServerDeps> = {},
  authOptions: Partial<CreateAuthOptions> = {},
) {
  database = await createTestDatabase("tenant");
  // The API and the assertions run with the rights production services have.
  handle = database.runtime;

  const baseAuthOptions: CreateAuthOptions = {
    db: handle.db,
    secret: "tenant-isolation-test-secret-0123456789",
    baseURL: "http://localhost:4000",
    appURL: "http://localhost:3000",
    rootDomain: "localhost",
    nodeEnv: "test",
    allowPublicSignUp: true,
    sendEmail: async () => undefined,
  };
  // The two workspace owners are provisioned server-side, as the seed script
  // and platform provisioning do (no inviter exists yet). Everyone else signs
  // up over HTTP through an invitation: the served auth is invite-only.
  const seedAuth = createAuth(baseAuthOptions);
  mailbox = createMailbox();
  const auth = createAuth({
    ...baseAuthOptions,
    allowPublicSignUp: false,
    sendEmail: mailbox.send,
    ...authOptions,
  });
  app = await buildApiServer({
    db: handle.db,
    auth,
    domainConfig,
    sendEmail: async () => undefined,
    sendGuestCode: (mail) => guestMail.send(mail),
    rateLimitMax: 1000,
    billingWebhookSecret: WEBHOOK_SECRET,
    paymentProviders: testProviders(),
    allowPublicSignUp: false,
    storage,
    liveScripts: storedScripts,
    ...(redis ? { redis } : {}),
    onRoute: ({ method, url }) => {
      for (const verb of [method].flat()) routes.push({ method: verb, url });
    },
    ...serverOptions,
  });
  register?.(app);
  await app.ready();

  const signUp = async (name: string, email: string) =>
    (await seedAuth.api.signUpEmail({ body: { name, email, password: PASSWORD } })).user.id;
  const ownerA = await signUp("Maya Okafor", "maya@starship.test");
  const ownerB = await signUp(`${B_MARK} Owner`, "owner@borealis.test");
  await handle.db.update(users).set({ emailVerified: true });
  await seedWorkspace("a", "Aurora", ownerA);
  await seedWorkspace("b", B_MARK, ownerB);
  await database.analyze();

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
  await database?.drop();
}

/** Updates planner stats after extra `beforeAll` or bulk test seeding. */
export async function analyzeTestDatabase() {
  await database.analyze();
}

export function asOwnerA(
  method: InjectOptions["method"],
  url: string,
  payload?: object,
  headers: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { cookie, "x-workspace-slug": "studio-a", ...headers },
    ...(payload ? { payload } : {}),
  });
}

/** A frame image in each workspace. Not in the shared seed: its byte would count in every storage suite. */
export async function seedFrameImages(): Promise<void> {
  await handle.db.insert(storyboardImages).values(
    ([["a", IMAGE_A, BOARD_A], ["b", IMAGE_B, BOARD_B]] as const).map(([ws, id, storyboardId]) => ({
      id, workspaceId: ws, storyboardId, originalObjectKey: `workspaces/${ws}/storyboards/${storyboardId}/${id}/original`, sizeBytes: 1,
    })),
  );
}
