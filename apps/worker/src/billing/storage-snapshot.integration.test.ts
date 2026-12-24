/**
 * B7d: the snapshot job is the fifth reader of the one storage number and the
 * only sender of storage alerts: one per crossing of 80%, 100% and the hard
 * stop, to the owners alone.
 */
import {
  createTestDatabase,
  DEFAULT_PLAN_CONFIG,
  deliverables,
  eq,
  notifications,
  outboxEvents,
  projectFileMedia,
  projectFiles,
  projects,
  rawFolders,
  storageUsageSnapshots,
  users,
  versions,
  workspaceMembers,
  workspaceResources,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { eventEnvelope, EMAIL_QUEUE, INBOX_QUEUE, typesForQueue } from "@repo/events";
import { consumeEmail, consumeInbox, parseConsumerEvent, type OutgoingEmail } from "@repo/events/consumers";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { computeWorkspaceStorageUsage } from "./metering.js";

let database: TestDatabase;
let handle: DbClientHandle;
const DAY = 86_400_000;
const START = new Date("2026-12-01T08:05:00.000Z");
const onDay = (n: number) => new Date(START.getTime() + n * DAY);

beforeAll(async () => {
  database = await createTestDatabase("worker_storage");
  handle = database.runtime;
  const { db } = database.migrator;
  await db.insert(users).values(
    ["owner", "owner2", "pm", "editor"].map((id) => ({ id, name: id, email: `${id}@starship.test`, emailVerified: true })),
  );
  for (const ws of ["a", "b"]) {
    await db.insert(workspaces).values({ id: ws, name: `Studio ${ws}`, slug: `studio-${ws}` });
    await db.insert(projects).values({ id: `p-${ws}`, workspaceId: ws, name: `Film ${ws}` });
    await db.insert(deliverables).values({ id: `d-${ws}`, workspaceId: ws, projectId: `p-${ws}`, name: "Cut" });
  }
  await db.insert(workspaceMembers).values([
    { id: "m-owner", workspaceId: "a", userId: "owner", role: "agency_owner" },
    { id: "m-owner2", workspaceId: "a", userId: "owner2", role: "agency_owner" },
    { id: "m-pm", workspaceId: "a", userId: "pm", role: "project_manager" },
    { id: "m-editor", workspaceId: "a", userId: "editor", role: "editor" },
    { id: "m-b", workspaceId: "b", userId: "owner", role: "agency_owner" },
  ]);
}, 60_000);
afterAll(async () => {
  await database?.drop();
});

/** Bills exactly `bytes` for workspace A: one project file. */
async function store(bytes: number) {
  const { db } = database.migrator;
  const id = randomUUID();
  await db.delete(projectFiles);
  await db.insert(projectFiles).values({
    id,
    workspaceId: "a",
    projectId: "p-a",
    name: "raw.mov",
    kind: "raw",
    mimeType: "video/quicktime",
    sizeBytes: bytes,
    objectKey: "workspaces/a/uploads/x/original",
    uploadedBy: "owner",
  });
  return id;
}
const plan = (set: Partial<typeof DEFAULT_PLAN_CONFIG>) =>
  database.migrator.db
    .update(workspaces)
    .set({ planConfig: { ...DEFAULT_PLAN_CONFIG, storageQuotaBytes: 1_000, burstPercent: 25, ...set } })
    .where(eq(workspaces.id, "a"));
const events = () => handle.db.select().from(outboxEvents).orderBy(outboxEvents.id);
const alerts = async () => (await events()).map((e) => (e.payload as { level: string }).level);

beforeEach(async () => {
  const { db } = database.migrator;
  for (const table of [versions, workspaceResources, projectFiles, storageUsageSnapshots, notifications, outboxEvents]) {
    await db.delete(table);
  }
  await plan({});
});

describe("the snapshot", () => {
  it("holds the number computed by hand, raw and deleted rows in and previews apart", async () => {
    const { db } = database.migrator;
    const version = (n: number, sizeBytes: number, originalKey = `workspaces/a/uploads/${n}/original`, deletedAt: Date | null = null) => ({
      id: `v-${n}`, workspaceId: "a", deliverableId: "d-a", versionNumber: n, originalKey, sizeBytes, uploadedBy: "owner", deletedAt, purgeAfter: deletedAt,
    });
    await db.insert(versions).values([
      version(1, 100),
      version(2, 40, undefined, START),
      version(3, 999, "workspaces/a/previews/3.mp4"),
    ]);
    await db.insert(workspaceResources).values({ id: "r", workspaceId: "a", title: "LUT", fileName: "l", url: "https://x.test/l", sizeBytes: 20 });
    const raw = await store(300);
    const folder = randomUUID();
    await db.insert(rawFolders).values({ id: folder, workspaceId: "a", projectId: "p-a", depth: 1, name: "Day 1" });
    await db.update(projectFiles).set({ rawFolderId: folder }).where(eq(projectFiles.id, raw));
    await db.insert(projectFileMedia).values({ projectFileId: raw, workspaceId: "a", status: "ready", sizeBytes: 1_000 });
    expect(await computeWorkspaceStorageUsage(handle.db, "a", START)).toMatchObject({ billedBytes: 460, previewBytes: 1_999 });
    const rows = await handle.db.select().from(storageUsageSnapshots);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspaceId: "a", billedBytes: 460, previewBytes: 1_999, snapshotDate: "2026-12-01" });
  });

  it("is one row a day, rewritten by a second run, even when two run at once", async () => {
    await store(900);
    await Promise.all([1, 2, 3, 4].map(() => computeWorkspaceStorageUsage(handle.db, "a", START)));
    await store(910);
    await computeWorkspaceStorageUsage(handle.db, "a", START);
    const rows = await handle.db.select().from(storageUsageSnapshots);
    expect(rows.map((r) => [r.snapshotDate, r.billedBytes])).toEqual([["2026-12-01", 910]]);
    // 90% was crossed once, whoever saw it first.
    expect(await alerts()).toEqual(["warning_80"]);
  });
});

describe("alerts", () => {
  /** One snapshot a day at these sizes; the alerts each day sent. */
  async function days(sizes: readonly number[]) {
    const sent: string[][] = [];
    for (const [n, bytes] of sizes.entries()) {
      const before = (await alerts()).length;
      await store(bytes);
      await computeWorkspaceStorageUsage(handle.db, "a", onDay(n));
      sent.push((await alerts()).slice(before));
    }
    return sent;
  }

  it("goes once per crossing of 80%, 100% and the plan's hard stop, to the byte", async () => {
    expect(await days([799, 800, 999, 1_000, 1_249, 1_250, 1_300])).toEqual([
      [], ["warning_80"], [], ["limit_100"], [], ["blocked_110"], [],
    ]);
  });

  it("goes again after falling and rising, and not on the way down", async () => {
    expect(await days([850, 1_100, 850, 700, 850])).toEqual([["warning_80"], ["limit_100"], [], [], ["warning_80"]]);
  });

  it("is one notice for a jump over several levels", async () => {
    expect(await days([100, 5_000])).toEqual([[], ["blocked_110"]]);
  });

  it("compares with the last snapshot, however old", async () => {
    await store(850);
    await computeWorkspaceStorageUsage(handle.db, "a", onDay(0));
    await computeWorkspaceStorageUsage(handle.db, "a", onDay(9));
    expect(await alerts()).toEqual(["warning_80"]);
  });

  it("reaches every owner in the Inbox and by email, and nobody else", async () => {
    await days([1_250]);
    const mails: OutgoingEmail[] = [];
    for (const row of await events()) {
      expect(typesForQueue(INBOX_QUEUE)).toContain(row.type);
      expect(typesForQueue(EMAIL_QUEUE)).toContain(row.type);
      const event = parseConsumerEvent(
        eventEnvelope({ ...row, id: String(row.id), attempts: 1 }, row.payload),
      );
      await consumeInbox({ db: handle.db }, event);
      await consumeEmail({ db: handle.db, deliver: async (mail) => (mails.push(mail), {}) }, event);
    }
    const inbox = await handle.db.select().from(notifications);
    expect(inbox.map((n) => n.userId).sort()).toEqual(["owner", "owner2"]);
    for (const row of inbox) {
      expect(row).toMatchObject({ workspaceId: "a", type: "storage_alert", linkUrl: "/billing", title: "Storage is full", projectId: null });
    }
    expect(mails.map((m) => m.to).sort()).toEqual(["owner2@starship.test", "owner@starship.test"]);
  });

  it("does not claim uploads are blocked when paid overage is on", async () => {
    await plan({ overageEnabled: true });
    await days([1_250]);
    const [row] = await events();
    await consumeInbox({ db: handle.db }, parseConsumerEvent(eventEnvelope({ ...row!, id: String(row!.id), attempts: 1 }, row!.payload)));
    const [notice] = await handle.db.select().from(notifications);
    expect(notice!.body).not.toMatch(/blocked/i);
    expect(notice!.body).toMatch(/overage/i);
  });
});
