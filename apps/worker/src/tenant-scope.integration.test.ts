/** The worker jobs that visit every workspace must keep each one to itself. */
import {
  createDb,
  notificationPreferences,
  projects,
  resetDatabase,
  storageUsageSnapshots,
  tasks,
  users,
  videoAssets,
  videoVersions,
  workflowStatuses,
  workspaceInvoices,
  workspaces,
  eq,
  type DbClientHandle,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeWorkspaceStorageUsage, enforceOverdueGracePeriods } from "./billing/metering.js";
import { collectDailyDigests } from "./digest/digest-service.js";

const serverUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
const testDbName = `codec_worker_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const testDbUrl = (() => {
  const url = new URL(serverUrl);
  url.pathname = `/${testDbName}`;
  return url.toString();
})();

const admin = createDb(serverUrl, { max: 1 });
let handle: DbClientHandle;
const now = new Date("2026-12-01T12:00:00.000Z");

beforeAll(async () => {
  await admin.pool.query(`CREATE DATABASE "${testDbName}"`);
  await resetDatabase(testDbUrl);
  handle = createDb(testDbUrl);
  const { db } = handle;

  await db.insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  for (const ws of ["a", "b"]) {
    await db.insert(workspaces).values({ id: ws, name: `Studio ${ws}`, slug: `studio-${ws}` });
    await db.insert(projects).values({ id: `p-${ws}`, workspaceId: ws, name: `Film ${ws}` });
    await db.insert(workflowStatuses).values({
      id: `s-${ws}`,
      workspaceId: ws,
      label: "Backlog",
      systemCategory: "backlog",
    });
    await db.insert(tasks).values({
      id: `t-${ws}`,
      workspaceId: ws,
      projectId: `p-${ws}`,
      statusId: `s-${ws}`,
      assigneeId: "u1",
      title: `Cut ${ws}`,
      dueAt: new Date(now.getTime() + 3_600_000),
    });
    await db
      .insert(videoAssets)
      .values({ id: `as-${ws}`, workspaceId: ws, projectId: `p-${ws}`, title: "Cut" });
    await db.insert(videoVersions).values({
      id: `v-${ws}`,
      workspaceId: ws,
      assetId: `as-${ws}`,
      versionNumber: 1,
      originalObjectKey: `${ws}/cut.mp4`,
      fileSizeBytes: ws === "a" ? 100 : 7,
    });
  }
  // Only workspace A has the digest switched on for this person.
  await db
    .insert(notificationPreferences)
    .values({
      id: "n-a",
      workspaceId: "a",
      userId: "u1",
      emailDailyDigest: true,
      unsubscribeToken: "digest-a",
    });
  await db.insert(workspaceInvoices).values({
    id: "inv-a",
    workspaceId: "a",
    amountCents: 100,
    dueAt: new Date("2020-01-01T00:00:00.000Z"),
  });
}, 60_000);

afterAll(async () => {
  await handle?.close();
  await admin.pool.query(`DROP DATABASE IF EXISTS "${testDbName}" WITH (FORCE)`);
  await admin.close();
});

describe("daily digest", () => {
  it("lists only tasks of the workspace whose preferences asked for it", async () => {
    const digests = await collectDailyDigests(handle.db, now);
    expect(digests).toHaveLength(1);
    expect(digests[0]!.workspaceId).toBe("a");
    expect(digests[0]!.lines.map((line) => line.title)).toEqual(["Cut a"]);
  });
});

describe("billing jobs", () => {
  it("meters only the workspace it was given", async () => {
    expect((await computeWorkspaceStorageUsage(handle.db, "a"))?.billedBytes).toBe(100);
    const snapshots = await handle.db.select().from(storageUsageSnapshots);
    expect(snapshots.map((s) => s.workspaceId)).toEqual(["a"]);
  });

  it("makes only the overdue workspace read-only", async () => {
    expect(await enforceOverdueGracePeriods(handle.db)).toEqual(["a"]);
    const [other] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "b"));
    expect(other!.status).toBe("active");
  });
});
