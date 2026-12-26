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

import { DelayedError, UnrecoverableError } from "bullmq";
import { MediaRejectedError } from "./media-policy.js";
import { createMediaSlot } from "./media-slot.js";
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

/** Every upload in order, with how many ran at once; `fail` decides which are refused. */
function watchUploads(fail: (key: string) => boolean = () => false) {
  const seen = { started: [] as string[], finished: [] as string[], cache: new Set<unknown>(), most: 0 };
  let running = 0;
  storage.putObjectFromFile = async (key, _file, _type, cacheControl) => {
    seen.started.push(key.split("/").at(-1)!);
    seen.cache.add(cacheControl);
    seen.most = Math.max(seen.most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    if (fail(key)) throw new Error(`refused ${key}`);
    seen.finished.push(key.split("/").at(-1)!);
    storage.finalize(key);
  };
  return seen;
}
const segments = Array.from({ length: 40 }, (_, i) => `480p_${String(i).padStart(4, "0")}.ts`);
const encodes = (names: string[]) =>
  media.encode.mockImplementation(async (_input: string, outDir: string) => ({
    masterPlaylistPath: path.join(outDir, "master.m3u8"),
    posterPath: path.join(outDir, "poster.webp"),
    files: names.map((name) => ({ localPath: path.join(outDir, name), relativeKey: name, contentType: "x" })),
  }));

describe("the upload", () => {
  it("runs side by side, and names no segment in a playlist before the segment is there", async () => {
    encodes(["480p.m3u8", "master.m3u8", ...segments, "poster.webp"]);
    const seen = watchUploads();
    await process();
    expect(seen.most).toBeGreaterThanOrEqual(8);
    expect(seen.most).toBeLessThanOrEqual(12);
    expect(seen.finished).toHaveLength(43);
    expect(seen.started.slice(-2)).toEqual(["480p.m3u8", "master.m3u8"]);
    expect(seen.finished.slice(-2)).toEqual(["480p.m3u8", "master.m3u8"]);
    expect([...seen.cache]).toEqual(["private, max-age=31536000, immutable"]);
  });

  it("tries a refused file again, for the client cannot send a stream twice", async () => {
    let refusals = 0;
    watchUploads((key) => key.endsWith("480p_0001.ts") && ++refusals <= 2);
    await process();
    expect(await row()).toMatchObject({ processingStatus: "ready" });
  });

  it("that fails leaves nothing behind, uploads no playlist, and may be tried again", async () => {
    encodes(["480p.m3u8", "master.m3u8", ...segments]);
    const seen = watchUploads((key) => key.endsWith("480p_0003.ts"));
    // An earlier start that crashed left this one.
    storage.finalize(`${prefix()}/480p_0999.ts`);
    storage.finalize(`workspaces/a/derived/${versionId}-other/p2/master.m3u8`);
    const failure: unknown = await process().catch((err: unknown) => err);
    expect((failure as Error).message).toContain("480p_0003.ts");
    expect(failure).not.toBeInstanceOf(UnrecoverableError);
    expect(seen.started.filter((name) => name.endsWith(".m3u8"))).toEqual([]);
    const started = seen.started.length;
    expect([...storage.objects.keys()]).toEqual([`workspaces/a/derived/${versionId}-other/p2/master.m3u8`]);
    expect(await row()).toMatchObject({ processingStatus: "failed", transcodeClaimedUntil: null });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.started).toHaveLength(started);
    expect([...storage.objects.keys()]).toHaveLength(1);

    watchUploads();
    await process();
    expect(await row()).toMatchObject({ processingStatus: "ready" });
  });
});

describe("a file that can never be encoded", () => {
  it("is refused once and not fetched again", async () => {
    media.probe.mockRejectedValue(new MediaRejectedError('Unsupported container "flv".'));
    await expect(process()).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await row()).toMatchObject({ processingStatus: "failed", transcodeError: 'Unsupported container "flv".' });
  });

  it("nor is a job that points outside its workspace", async () => {
    const data = { ...job().data, originalObjectKey: "workspaces/b/uploads/x/original" };
    await expect(process({ data })).rejects.toBeInstanceOf(UnrecoverableError);
    expect(storage.getObjectToFile).not.toHaveBeenCalled();
  });
});

describe("an encode that lost its version", () => {
  it("to a deletion takes its files along", async () => {
    storage.putObjectFromFile = async (key) => {
      storage.finalize(key);
      if (key.endsWith("master.m3u8")) await db().update(versions).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(versions.id, versionId));
    };
    expect(await process()).toMatchObject({ skipped: true });
    expect([...storage.objects.keys()]).toEqual([]);
  });

  it("to a row that is gone takes its files along too", async () => {
    storage.putObjectFromFile = async (key) => {
      storage.finalize(key);
      if (key.endsWith("master.m3u8")) await db().delete(versions).where(eq(versions.id, versionId));
    };
    await process().catch(() => undefined);
    expect([...storage.objects.keys()]).toEqual([]);
  });

  it.each([
    ["that is still at it", { transcodeAttempts: 2 }],
    ["that has finished", { transcodeAttempts: 0, processingStatus: "ready" as const }],
  ])("to another start %s leaves that one's files and status alone", async (_name, set) => {
    storage.putObjectFromFile = async (key) => {
      storage.finalize(key);
      if (!key.endsWith("480p_0001.ts")) return;
      await db().update(versions).set(set).where(eq(versions.id, versionId));
      throw new Error("the line dropped");
    };
    await expect(process()).rejects.toThrow("the line dropped");
    expect([...storage.objects.keys()]).toContain(`${prefix()}/480p_0000.ts`);
    expect(await row()).toMatchObject({ processingStatus: "processing", ...set });
  });
});

describe("a worker that is told to stop", () => {
  const stoppable = (slot = createMediaSlot()) => {
    const stop = new AbortController();
    const delayed = vi.fn(async () => undefined);
    const run = () => createVideoTranscodeProcessor({ db: db(), storage, tmpRootDir: root, slot, stopping: stop.signal })(job({ moveToDelayed: delayed }), "token");
    return { stop, delayed, run, slot };
  };
  const never = () => new Promise<never>(() => undefined);
  const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("killed"))));

  it.each(["download", "encode", "upload"])("gives the job back during the %s, with nothing left and nothing counted", async (stage) => {
    const { stop, delayed, run } = stoppable();
    let isThere!: () => void;
    const reached = new Promise<void>((resolve) => (isThere = resolve));
    if (stage === "download") storage.getObjectToFile = () => (isThere(), never());
    if (stage === "encode") media.encode.mockImplementation((_in: string, _out: string, _meta: unknown, signal: AbortSignal) => (isThere(), aborted(signal)));
    if (stage === "upload") {
      storage.putObjectFromFile = (key) => {
        if (key.endsWith("_0000.ts")) return Promise.resolve(storage.finalize(key));
        isThere();
        return never();
      };
    }
    const running = run().catch((err: unknown) => err);
    await reached;
    stop.abort();
    expect(await running).toBeInstanceOf(DelayedError);
    expect(delayed).toHaveBeenCalledWith(expect.any(Number), "token");
    expect([...storage.objects.keys()]).toEqual([]);
    // Free for the next worker at once, and not a step towards being given up.
    expect(await row()).toMatchObject({ processingStatus: "processing", transcodeClaimedUntil: null, transcodeAttempts: 0, transcodeError: null });
  });

  it("does not begin the video that waited for the slot", async () => {
    const { stop, delayed, run, slot } = stoppable();
    let open!: () => void;
    const preview = slot.run(() => new Promise<void>((resolve) => (open = resolve)));
    const running = run().catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop.abort();
    open();
    await preview;
    expect(await running).toBeInstanceOf(DelayedError);
    expect(delayed).toHaveBeenCalledTimes(1);
    expect(storage.getObjectToFile).not.toHaveBeenCalled();
    expect(await row()).toMatchObject({ transcodeAttempts: 0, transcodeClaimedUntil: null });
  });
});
