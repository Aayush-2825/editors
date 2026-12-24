/** B7d: the one storage sum, as a scope and the console's lookup give it. */
import { isDerivedPreviewKey } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sumBilledStorageByWorkspace } from "../src/lookups.js";
import { createRepository } from "../src/repository/scoped.js";
import { deliverables, eq, projectFileMedia, projectFiles, projects, users, versions, workspaceResources, workspaces } from "../src/testing.js";
import { createTempDatabase } from "./temp-database.js";

let database: Awaited<ReturnType<typeof createTempDatabase>>;
/** Every shape `isDerivedPreviewKey` has to judge; each version weighs one more bit. */
const KEYS = [
  "workspaces/a/uploads/1/original",
  "previews/a/1.mp4",
  "/previews/a/1.mp4",
  "//previews/a/1.mp4",
  "workspaces/a/previews/1.mp4",
  "previews",
  "my-previews/1.mp4",
  "workspaces/a/my-previews/1.mp4",
  "workspaces/a/PREVIEWS/1.mp4",
  "a/previews",
];

beforeAll(async () => {
  database = await createTempDatabase("storage_usage");
  const { db } = database.handle;
  await db.insert(users).values({ id: "u", name: "Maya", email: "maya@starship.test" });
  for (const id of ["a", "b", "empty"]) await db.insert(workspaces).values({ id, name: id, slug: id });
  for (const ws of ["a", "b"]) {
    await db.insert(projects).values({ id: `p-${ws}`, workspaceId: ws, name: "P" });
    await db.insert(deliverables).values({ id: `d-${ws}`, workspaceId: ws, projectId: `p-${ws}`, name: "D" });
  }
  await db.insert(versions).values(
    KEYS.map((originalKey, n) => ({
      id: `v${n}`, workspaceId: "a", deliverableId: "d-a", versionNumber: n + 1, originalKey, sizeBytes: 2 ** n, uploadedBy: "u",
    })),
  );
  await db.insert(versions).values({
    id: "v-b", workspaceId: "b", deliverableId: "d-b", versionNumber: 1, originalKey: "b/1", sizeBytes: 3_000_000_000_000, uploadedBy: "u",
  });
}, 60_000);
afterAll(() => database?.drop());

const scope = (id: string) => createRepository(database.handle.db).systemScope(id, "storage usage test");

describe("storageUsage", () => {
  it("tells previews from originals exactly as isDerivedPreviewKey does", async () => {
    const weigh = (preview: boolean) =>
      KEYS.reduce((sum, key, n) => (isDerivedPreviewKey(key) === preview ? sum + 2 ** n : sum), 0);
    expect(weigh(true)).toBeGreaterThan(0);
    expect(await scope("a").storageUsage()).toEqual({ billedBytes: weigh(false), deletedBytes: 0, previewBytes: weigh(true) });
  });

  it("is zero for a workspace with nothing, and past 32 bits for one with terabytes", async () => {
    expect(await scope("empty").storageUsage()).toEqual({ billedBytes: 0, deletedBytes: 0, previewBytes: 0 });
    expect(await scope("b").storageUsage()).toEqual({ billedBytes: 3_000_000_000_000, deletedBytes: 0, previewBytes: 0 });
  });

  it("counts the previews of project files as previews, and their originals as stored", async () => {
    const before = await scope("empty").storageUsage();
    const { db } = database.handle;
    await db.insert(projects).values({ id: "p-empty", workspaceId: "empty", name: "P" });
    await db.insert(projectFiles).values({ id: "00000000-0000-4000-8000-0000000000f1", workspaceId: "empty", projectId: "p-empty", name: "clip.mov", kind: "raw", mimeType: "video/quicktime", sizeBytes: 5, objectKey: "workspaces/empty/uploads/f/original", uploadedBy: "u" });
    await db.insert(projectFileMedia).values({ projectFileId: "00000000-0000-4000-8000-0000000000f1", workspaceId: "empty", status: "ready", sizeBytes: 3 });
    expect(await scope("empty").storageUsage()).toEqual({ billedBytes: before.billedBytes + 5, deletedBytes: 0, previewBytes: before.previewBytes + 3 });
    await db.delete(projects).where(eq(projects.id, "p-empty"));
    expect(await scope("empty").storageUsage()).toEqual(before);
  });

  it("is the console's number for every workspace", async () => {
    for (const row of await sumBilledStorageByWorkspace(database.handle.db)) {
      const { workspaceId, ...usage } = row;
      expect(await scope(workspaceId).storageUsage()).toEqual(usage);
    }
  });

  it("sees what its own transaction wrote", async () => {
    await scope("empty").transaction(async (tx) => {
      await tx.insert(workspaceResources).values({ id: "r", title: "LUT", fileName: "l", url: "https://x.test/l", sizeBytes: 9 });
      expect(await tx.storageUsage()).toEqual({ billedBytes: 9, deletedBytes: 0, previewBytes: 0 });
    });
  });
});
