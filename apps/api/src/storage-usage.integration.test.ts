/**
 * B7d: one storage number. The owner page, both platform consoles, the
 * workload widget and the upload gate give the number computed by hand here,
 * and nobody without `view_billing` is told it. (The snapshot job is the fifth
 * reader: `apps/worker/src/billing/storage-snapshot.integration.test.ts`.)
 */
import { createFakeStorage } from "@repo/storage/testing";
import {
  and,
  DEFAULT_PLAN_CONFIG,
  eq,
  notifications,
  outboxEvents,
  projectFileMedia,
  projectFiles,
  rawFolders,
  storageUsageSnapshots,
  auditLogs,
  uploadReservations,
  uploadSessions,
  users,
  versions,
  workspaceMembers,
  workspaceResources,
  workspaces,
} from "@repo/db/testing";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, asOwnerA, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { sqlOf } from "../test/queries.js";

/**
 * Originals 100 + 40 deleted + 3 failed, library 20, raw 300 (180 loose, 120 in
 * a raw folder) + 5 deleted. Previews, of versions and of raw files, are never billed.
 */
const BILLED = 468;
const RAW_PREVIEWS = 250;
const PREVIEWS = 1_000;
/** Unexpired reservations, the fixture's 1 byte included: the gate counts them, no one else does. */
const RESERVED = 51;
const day = 86_400_000;

beforeAll(async () => {
  await startHarnessWith(undefined, createFakeStorage());
  const { db } = handle;
  const [owner] = await db.select().from(users).where(eq(users.email, "maya@starship.test"));
  const by = owner!.id;
  const version = (n: number, sizeBytes: number, set: Partial<typeof versions.$inferInsert> = {}) => ({
    id: `stored-${n}`,
    workspaceId: "a",
    deliverableId: "asset-a",
    versionNumber: 10 + n,
    originalKey: `workspaces/a/uploads/${n}/original`,
    sizeBytes,
    uploadedBy: by,
    ...set,
  });
  const file = (ws: "a" | "b", sizeBytes: number, deletedAt: Date | null = null, rawFolderId: string | null = null) => ({
    id: randomUUID(),
    workspaceId: ws,
    projectId: `project-${ws}`,
    rawFolderId,
    name: "raw.mov",
    kind: "raw" as const,
    mimeType: "video/quicktime",
    sizeBytes,
    objectKey: `workspaces/${ws}/uploads/${randomUUID()}/original`,
    uploadedBy: by,
    deletedAt,
    purgeAfter: deletedAt,
  });
  await db.insert(versions).values([
    version(1, 100),
    version(2, 40, { deletedAt: new Date(), purgeAfter: new Date() }),
    version(3, 3, { processingStatus: "failed" }),
    version(4, PREVIEWS - RAW_PREVIEWS - 1, { originalKey: "workspaces/a/previews/4/720p.mp4" }),
    version(5, 1, { originalKey: "/previews/a/5.mp4" }),
  ]);
  await db.insert(workspaceResources).values({
    id: "stored-lut",
    workspaceId: "a",
    title: "LUTs",
    fileName: "luts.zip",
    url: "https://files.starship.test/luts.zip",
    sizeBytes: 20,
  });
  const folderId = randomUUID();
  await db.insert(rawFolders).values({ id: folderId, workspaceId: "a", projectId: "project-a", depth: 1, name: "Day 1" });
  const inFolder = file("a", 120, null, folderId);
  await db.insert(projectFiles).values([file("a", 180), inFolder, { ...file("a", 5, new Date()), purgeAfter: new Date() }, file("b", 77_777)]);
  await db.insert(projectFileMedia).values({ projectFileId: inFolder.id, workspaceId: "a", status: "ready", sizeBytes: RAW_PREVIEWS });
  const reservation = (id: string, reservedBytes: number, set: Partial<typeof uploadReservations.$inferInsert> = {}) => ({
    id,
    workspaceId: "a",
    createdById: by,
    objectKey: `workspaces/a/uploads/${id}/original`,
    reservedBytes,
    expiresAt: new Date(Date.now() + day),
    ...set,
  });
  await db.insert(uploadReservations).values([
    reservation(randomUUID(), RESERVED - 1),
    reservation(randomUUID(), 7_000, { expiresAt: new Date(Date.now() - day) }),
    reservation(randomUUID(), 9_000, { status: "aborted" }),
  ]);
}, 60_000);
afterAll(stopHarness);

const setPlan = (set: Partial<typeof DEFAULT_PLAN_CONFIG>) =>
  handle.db
    .update(workspaces)
    .set({ planConfig: { ...DEFAULT_PLAN_CONFIG, tierName: "Borealis Gold", ...set } })
    .where(eq(workspaces.id, "a"));
const setRole = (role: "agency_owner" | "project_manager" | "editor" | "scriptwriter" | "client_reviewer") =>
  handle.db
    .update(workspaceMembers)
    .set({ role, clientId: role === "client_reviewer" ? "client-a" : null })
    .where(eq(workspaceMembers.id, "member-a"));
const setAdmin = (isPlatformAdmin: boolean) =>
  handle.db.update(users).set({ isPlatformAdmin }).where(eq(users.email, "maya@starship.test"));

beforeEach(async () => {
  await setRole("agency_owner");
  await setPlan({ storageQuotaBytes: 1_000_000 });
});

const platform = async (url: string) => {
  await setAdmin(true);
  try {
    const res = await app.inject({ method: "GET", url: `/api/v1/platform${url}`, headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  } finally {
    await setAdmin(false);
  }
};
const initiate = (size: number) =>
  app.inject({
    method: "POST",
    url: "/api/v1/workspace/uploads",
    headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": randomUUID() },
    payload: { intent: "new_deliverable", projectId: "project-a", newDeliverableName: "Cut", fileName: "cut.mp4", size, mime: "video/mp4" },
  });
/** Takes back what an accepted upload reserved. */
async function release(response: { statusCode: number; json: () => { id: string } }) {
  if (response.statusCode !== 201) return;
  const { id } = response.json();
  await handle.db.delete(uploadSessions).where(eq(uploadSessions.id, id));
  await handle.db.delete(uploadReservations).where(eq(uploadReservations.id, id));
}
async function uploadStatus(size: number) {
  const res = await initiate(size);
  await release(res);
  return res.statusCode;
}

describe("every reader gives the number computed by hand", () => {
  it("the owner page", async () => {
    const res = await asOwnerA("GET", "/billing");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ billedBytes: BILLED, previewBytes: PREVIEWS });
  });

  it("the console, one workspace and the list", async () => {
    expect(await platform("/workspaces/a/billing")).toMatchObject({ billedBytes: BILLED, previewBytes: PREVIEWS });
    const { workspaces: rows } = (await platform("/billing")) as { workspaces: { id: string; billedBytes: number }[] };
    expect(Object.fromEntries(rows.map((row) => [row.id, row.billedBytes]))).toEqual({ a: BILLED, b: 77_777 });
  });

  it("the workload widget", async () => {
    const res = await asOwnerA("GET", "/workload");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().storage).toEqual({ usedBytes: BILLED, quotaBytes: 1_000_000, burstBytes: 1_100_000 });
  });

  it("the upload gate, which adds the open reservations", async () => {
    // Exactly one free byte.
    await setPlan({ storageQuotaBytes: BILLED + RESERVED + 1, burstPercent: 0 });
    expect(await uploadStatus(2)).toBe(413);
    expect(await uploadStatus(1)).toBe(201);
  });
});

describe("the hard stop is the plan's burst, in bytes", () => {
  beforeEach(async () => {
    await handle.db.update(uploadReservations).set({ status: "aborted" }).where(eq(uploadReservations.workspaceId, "a"));
  });

  /** A project file sized so that the workspace bills exactly `bytes`. */
  async function bill(bytes: number) {
    await handle.db
      .update(workspaceResources)
      .set({ sizeBytes: bytes - (BILLED - 20) })
      .where(eq(workspaceResources.id, "stored-lut"));
  }
  afterAll(() => bill(BILLED));

  const state = async () =>
    (await asOwnerA("GET", "/billing")).json().quotaState as { level: string; uploadsBlocked: boolean };

  it.each([
    // quota 10,000; burst 10%: 80% = 8,000, 100% = 10,000, stop = 11,000
    [10, 7_999, "ok", 201],
    [10, 8_000, "warning_80", 201],
    [10, 9_999, "warning_80", 201],
    [10, 10_000, "limit_100", 201],
    [10, 10_999, "limit_100", 201],
    [10, 11_000, "blocked_110", 413],
    [10, 11_001, "blocked_110", 413],
    // burst 25%: the stop moves with the plan
    [25, 11_000, "limit_100", 201],
    [25, 12_499, "limit_100", 201],
    [25, 12_500, "blocked_110", 413],
    // no burst: full is the stop
    [0, 9_999, "warning_80", 201],
    [0, 10_000, "blocked_110", 413],
  ])("burst %i, %i bytes used: %s, and one more byte is %i", async (burstPercent, used, level, upload) => {
    await setPlan({ storageQuotaBytes: 10_000, burstPercent });
    await bill(used);
    expect(await state()).toMatchObject({ level, uploadsBlocked: upload === 413 });
    expect(await uploadStatus(1)).toBe(upload);
  });

  it("paid overage lifts the stop, and the state says so", async () => {
    await setPlan({ storageQuotaBytes: 10_000, burstPercent: 10, overageEnabled: true });
    await bill(12_000);
    expect(await state()).toMatchObject({ level: "blocked_110", uploadsBlocked: false });
    expect(await uploadStatus(1)).toBe(201);
  });
});

describe("the billing GET writes nothing", () => {
  it.each([80, 100, 110])("at %i percent of the quota", async (percent) => {
    await setPlan({ storageQuotaBytes: Math.floor((BILLED * 100) / percent) });
    const rows = async () =>
      Promise.all(
        [notifications, outboxEvents, storageUsageSnapshots, auditLogs].map(
          async (table) => (await handle.db.select().from(table)).length,
        ),
      );
    const before = await rows();
    expect((await asOwnerA("GET", "/billing")).statusCode).toBe(200);
    expect(await rows()).toEqual(before);
    expect(
      await handle.db
        .select()
        .from(notifications)
        .where(and(eq(notifications.workspaceId, "a"), eq(notifications.type, "storage_alert"))),
    ).toEqual([]);
  });
});

describe("only `view_billing` is told about storage, plan or debt", () => {
  const PLAN_WORDS = /Borealis Gold|storageQuota|quotaBytes|usedBytes|billedBytes|previewBytes|planConfig|priceCents|setupFee|lockSource|burst/i;
  const READS = ["/current", "/workload?myProjectsOnly=true", "/portal"];

  beforeEach(() => setPlan({ storageQuotaBytes: 1_000_000, priceCents: 424_200, currency: "USD" }));

  it.each(["project_manager", "editor", "scriptwriter", "client_reviewer"] as const)("%s", async (role) => {
    await setRole(role);
    for (const url of ["/billing", "/billing/invoices"]) {
      expect([url, (await asOwnerA("GET", url)).statusCode]).toEqual([url, 403]);
    }
    for (const url of READS) {
      const res = await asOwnerA("GET", url);
      expect([url, res.statusCode]).toEqual([url, role === "client_reviewer" && url.startsWith("/workload") ? 403 : 200]);
      expect(res.body).not.toMatch(PLAN_WORDS);
    }
  });

  it("a project manager's team workload has no storage field", async () => {
    await setRole("project_manager");
    const res = await asOwnerA("GET", "/workload");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).not.toHaveProperty("storage");
    expect(res.json()).toHaveProperty("summary");
  });

  it("the workload reads the plan only for who is shown storage", async () => {
    const plans = async () => (await sqlOf(() => asOwnerA("GET", "/workload"))).filter((text) => text.startsWith('select "plan_config" from')).length;
    expect(await plans()).toBe(1);
    await setRole("project_manager");
    expect(await plans()).toBe(0);
  });

  it("the owner still gets the plan with the current workspace", async () => {
    const res = await asOwnerA("GET", "/current");
    expect(res.json().workspace).toMatchObject({ planConfig: { tierName: "Borealis Gold" }, setupFeeStatus: "pending", lockSource: null });
  });
});
