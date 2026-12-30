/** The worker jobs that visit every workspace must keep each one to itself. */
import { existsSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import {
  notificationPreferences,
  projects,
  storageUsageSnapshots,
  tasks,
  users,
  deliverables,
  versions,
  workflowStatuses,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
  eq,
  type DbClientHandle,
  createTestDatabase,
  type TestDatabase,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { computeWorkspaceStorageUsage, enforceOverdueGracePeriods } from "./billing/metering.js";
import { runDailyDigests, type Digest } from "@repo/events/consumers";
import { createVideoTranscodeProcessor } from "./video/video-worker.js";

// ffmpeg itself is covered by transcode.test.ts; here only the status writes matter.
vi.mock("./video/transcode.js", () => ({
  POSTER_FILE: "poster.webp",
  probeVideoMetadata: async () => ({
    durationMs: 10_010,
    fps: 30,
    fpsNum: 30_000,
    fpsDen: 1_001,
    proxyFpsNum: 30_000,
    proxyFpsDen: 1_001,
    vfr: false,
    demuxer: "mov",
    width: 1920,
    height: 1080,
    hasAudio: false,
  }),
  transcodeToHlsAndAssets: async () => ({ files: [] }),
}));


let database: TestDatabase;
let handle: DbClientHandle;
const now = new Date("2026-12-01T12:00:00.000Z");

beforeAll(async () => {
  database = await createTestDatabase("worker");
  handle = database.runtime;
  const { db } = handle;

  await db.insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  for (const ws of ["a", "b"]) {
    await db.insert(workspaces).values({ id: ws, name: `Studio ${ws}`, slug: `studio-${ws}` });
    await db.insert(workspaceMembers).values({ id: `m-${ws}`, workspaceId: ws, userId: "u1", role: "agency_owner" });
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
      .insert(deliverables)
      .values({ id: `as-${ws}`, workspaceId: ws, projectId: `p-${ws}`, name: "Cut" });
    await db.insert(versions).values({
      id: `v-${ws}`,
      workspaceId: ws,
      deliverableId: `as-${ws}`,
      versionNumber: 1,
      originalKey: `${ws}/cut.mp4`,
      sizeBytes: ws === "a" ? 100 : 7,
      uploadedBy: "u1",
    });
  }
  // A preferences row in A only; in B the team's default, on, applies.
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
  // An abandoned storage checkout, just as old.
  await db.insert(workspaceInvoices).values({
    id: "inv-b-storage",
    workspaceId: "b",
    amountCents: 500,
    kind: "storage", storageGb: 1,
    dueAt: new Date("2020-01-01T00:00:00.000Z"),
  });
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

describe("daily digest", () => {
  it("builds each workspace's own, from its own rows", async () => {
    const sent: Digest[] = [];
    await runDailyDigests({ db: handle.db, now: () => now, send: async (digest) => void sent.push(digest) });
    for (const digest of sent) expect(digest.lines.map((line) => line.text).join()).not.toContain(digest.workspaceId === "a" ? "Cut b" : "Cut a");
    expect(sent.filter((digest) => digest.workspaceId === "a").flatMap((digest) => digest.lines.map((line) => line.text)).join()).toContain("Cut a");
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
    const [locked] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
    expect(locked).toMatchObject({ status: "read_only", lockSource: "overdue" });
  });
});

describe("video transcode job", () => {
  const run = (
    getObjectToFile: () => Promise<void>,
    keys: { originalObjectKey: string; previewPrefix: string } = {
      originalObjectKey: "workspaces/a/uploads/s-1/original",
      previewPrefix: "workspaces/a/derived/v-a/p1",
    },
  ) =>
    createVideoTranscodeProcessor({
      db: handle.db,
      storage: { getObjectToFile, putObjectFromFile: async () => undefined } as never,
      tmpRootDir: tmpdir(),
    })({
      id: "job-1",
      data: {
        workspaceId: "a",
        assetId: "as-a",
        versionId: "v-a",
        ...keys,
      },
    });
  const version = async () =>
    (await handle.db.select().from(versions).where(eq(versions.id, "v-a")))[0]!;

  it("rejects a job whose output prefix points at another workspace, before any status change, directory or storage read", async () => {
    const download = vi.fn(async () => undefined);
    const before = await version();
    await expect(
      run(download, {
        originalObjectKey: "workspaces/a/uploads/s-1/original",
        previewPrefix: "workspaces/b/derived/v-a/p1",
      }),
    ).rejects.toThrow("not this version's derived folder");
    expect(download).not.toHaveBeenCalled();
    // Rejected before the work directory exists, and a pending version is left as it was.
    expect(existsSync(path.join(tmpdir(), "v-a-job-1"))).toBe(false);
    expect(await version()).toMatchObject({ processingStatus: before.processingStatus, rowVersion: before.rowVersion });
  });

  it("fails a version that is already processing when its job is rejected", async () => {
    await handle.db.update(versions).set({ processingStatus: "processing" }).where(eq(versions.id, "v-a"));
    await expect(
      run(async () => undefined, {
        originalObjectKey: "workspaces/a/uploads/s-1/original",
        previewPrefix: "workspaces/a/derived/v-a/%2e%2e/p1",
      }),
    ).rejects.toThrow("not this version's derived folder");
    expect(await version()).toMatchObject({ processingStatus: "failed" });
  });

  it("records a failure, then a retry stores the rational frame rate", async () => {
    await expect(run(() => Promise.reject(new Error("no such object")))).rejects.toThrow();
    expect(await version()).toMatchObject({
      processingStatus: "failed",
      transcodeError: "no such object",
    });

    await run(async () => undefined);
    expect(await version()).toMatchObject({
      processingStatus: "ready",
      transcodeError: null,
      fpsNum: 30_000,
      fpsDen: 1_001,
      durationFrames: 300,
    });
  });

  it("leaves a finished version alone when the job is delivered again", async () => {
    const before = await version();
    expect(await run(() => Promise.reject(new Error("unused")))).toMatchObject({ skipped: true });
    expect((await version()).rowVersion).toBe(before.rowVersion);
  });
});
