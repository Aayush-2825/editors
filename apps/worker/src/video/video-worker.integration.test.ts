/** What a review encode leaves in storage and on its version (§9.1, §9.3), with FFmpeg replaced. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createTestDatabase, deliverables, eq, projects, users, versions, workspaces, type TestDatabase } from "@repo/db/testing";
import { buildDerivedPrefix } from "@repo/storage";
import { createFakeStorage, type FakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const media = vi.hoisted(() => ({ probe: vi.fn(), encode: vi.fn() }));
vi.mock("./transcode.js", async (original) => ({
  ...(await original<typeof import("./transcode.js")>()),
  probeVideoMetadata: media.probe,
  transcodeToHlsAndAssets: media.encode,
}));

import { createVideoTranscodeProcessor } from "./video-worker.js";

let database: TestDatabase;
let root: string;
let storage: FakeStorage;
let next = 0;
let versionId: string;
const db = () => database.runtime.db;
const row = async () => (await db().select().from(versions).where(eq(versions.id, versionId)))[0]!;
const prefix = () => buildDerivedPrefix("a", versionId);
const FILES = ["480p.m3u8", "480p_0000.ts", "480p_0001.ts", "master.m3u8", "poster.webp"];

const job = (over: Record<string, unknown> = {}) => ({
  id: "job",
  data: {
    workspaceId: "a",
    assetId: "as-a",
    versionId,
    originalObjectKey: `workspaces/a/uploads/${versionId}/original`,
    previewPrefix: prefix(),
  },
  ...over,
});
const process = (over?: Record<string, unknown>) => createVideoTranscodeProcessor({ db: db(), storage, tmpRootDir: root })(job(over), "token");

beforeAll(async () => {
  database = await createTestDatabase("video_worker");
  root = await mkdtemp(path.join(tmpdir(), "video-worker-"));
  await db().insert(users).values({ id: "u1", name: "Maya", email: "maya@starship.test" });
  await db().insert(workspaces).values({ id: "a", name: "Studio a", slug: "studio-a" });
  await db().insert(projects).values({ id: "p-a", workspaceId: "a", name: "Film" });
  await db().insert(deliverables).values({ id: "as-a", workspaceId: "a", projectId: "p-a", name: "Cut" });
}, 60_000);
afterAll(async () => {
  await database?.drop();
  await rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  versionId = `v-${++next}`;
  await db().insert(versions).values({
    id: versionId,
    workspaceId: "a",
    deliverableId: "as-a",
    versionNumber: next,
    originalKey: `workspaces/a/uploads/${versionId}/original`,
    uploadedBy: "u1",
    processingStatus: "processing",
  });
  storage = createFakeStorage();
  storage.getObjectToFile = vi.fn(async () => undefined);
  storage.putObjectFromFile = vi.fn(async (key: string) => storage.finalize(key));
  media.probe.mockReset().mockResolvedValue({ durationMs: 4000, fpsNum: 25, fpsDen: 1, width: 1280, height: 720 });
  media.encode.mockReset().mockImplementation(async (_input: string, outDir: string) => {
    const files = FILES.map((name) => ({ localPath: path.join(outDir, name), relativeKey: name, contentType: "x" }));
    await (await import("node:fs/promises")).mkdir(outDir, { recursive: true });
    await Promise.all(files.map((file) => writeFile(file.localPath, "x")));
    return { masterPlaylistPath: path.join(outDir, "master.m3u8"), posterPath: path.join(outDir, "poster.webp"), files };
  });
});

describe("a finished encode", () => {
  it("is recorded under the second pipeline, with a WebP poster and no sprites", async () => {
    await process();
    expect(prefix()).toBe(`workspaces/a/derived/${versionId}/p2`);
    expect(await row()).toMatchObject({
      processingStatus: "ready",
      hlsMasterKey: `${prefix()}/master.m3u8`,
      posterKey: `${prefix()}/poster.webp`,
      vttSpriteKey: null,
      durationFrames: 100,
      transcodeAttempts: 0,
    });
    expect([...storage.objects.keys()].sort()).toEqual(FILES.map((name) => `${prefix()}/${name}`));
  });
});
