/**
 * The previews of raw footage (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4): one claim at
 * a time, taken over when its lease ends, and nothing outside its own workspace.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createRepository,
  createTestDatabase,
  eq,
  projectFileMedia,
  projectFiles,
  projects,
  users,
  workspaces,
  type TestDatabase,
} from "@repo/db/testing";
import { DelayedError } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaRejectedError } from "./media-policy.js";
import type { Preview, RenderPreview } from "./preview.js";
import { createMediaSlot, type MediaSlot } from "./media-slot.js";
import { createPreviewProcessor, MAX_PREVIEW_ATTEMPTS, PREVIEW_LEASE_MS } from "./preview-worker.js";

let database: TestDatabase;
let root: string;
const db = () => database.runtime.db;

beforeAll(async () => {
  database = await createTestDatabase("raw_preview");
  root = await mkdtemp(path.join(tmpdir(), "raw-preview-"));
  await db().insert(users).values({ id: "u", name: "Maya", email: "maya@starship.test" });
  for (const id of ["a", "b"]) {
    await db().insert(workspaces).values({ id, name: id, slug: id });
    await db().insert(projects).values({ id: `p-${id}`, workspaceId: id, name: "Film" });
  }
}, 60_000);
afterAll(async () => {
  await database?.drop();
  await rm(root, { recursive: true, force: true });
});

let fileId: string;
const KEY = () => `workspaces/a/uploads/${fileId}/original`;
beforeEach(async () => {
  fileId = randomUUID();
  await db().insert(projectFiles).values({
    id: fileId, workspaceId: "a", projectId: "p-a", name: "clip.mov", kind: "raw", mimeType: "video/quicktime", sizeBytes: 1000, objectKey: KEY(), uploadedBy: "u",
  });
  await db().insert(projectFileMedia).values({ projectFileId: fileId, workspaceId: "a" });
});
const media = async () => (await db().select().from(projectFileMedia).where(eq(projectFileMedia.projectFileId, fileId)))[0];
const setMedia = (set: Partial<typeof projectFileMedia.$inferInsert>) =>
  db().update(projectFileMedia).set(set).where(eq(projectFileMedia.projectFileId, fileId));

/** What ffmpeg would have left behind: a poster of 300 bytes and a proxy of 700. */
const rendered: RenderPreview = async (_input, outDir) => {
  await writeFile(path.join(outDir, "poster.jpg"), "p".repeat(300));
  await writeFile(path.join(outDir, "proxy.mp4"), "v".repeat(700));
  return { poster: "poster.jpg", proxy: "proxy.mp4", width: 3840, height: 2160, durationMs: 4200 } satisfies Preview;
};
const stored = new Set<string>();
beforeEach(() => stored.clear());
const storage = () => ({
  getObjectToFile: vi.fn<(key: string, to: string) => Promise<undefined>>(async () => undefined),
  putObjectFromFile: vi.fn<(key: string, from: string, type: string, cache?: string) => Promise<undefined>>(async (key) => void stored.add(key)),
  listObjects: async function* (prefix: string) {
    for (const key of stored) if (key.startsWith(prefix)) yield { key, sizeBytes: 1 };
  },
  deleteObjects: async (keys: readonly string[]) => keys.forEach((key) => stored.delete(key)),
});
function job(over: Partial<{ workspaceId: string; projectFileId: string; timestamp: number }> = {}) {
  const { timestamp = Date.now(), ...data } = over;
  return {
    id: "job",
    timestamp,
    data: { workspaceId: "a", projectFileId: fileId, ...data },
    moveToDelayed: vi.fn<(at: number, token?: string) => Promise<undefined>>(async () => undefined),
  };
}
const run = (options: { render?: RenderPreview; store?: ReturnType<typeof storage>; as?: ReturnType<typeof job>; isBusy?: () => Promise<boolean>; slot?: MediaSlot } = {}) =>
  createPreviewProcessor({
    db: db(),
    storage: (options.store ?? storage()) as never,
    tmpRootDir: root,
    render: options.render ?? rendered,
    isBusy: options.isBusy ?? (async () => false),
    slot: options.slot,
  })(options.as ?? job());

describe("a preview", () => {
  it("is stored in the file's own derived folder and recorded, with its size in the preview column", async () => {
    const usage = () => createRepository(db()).systemScope("a", "test").storageUsage();
    const before = await usage();
    const store = storage();
    await run({ store });
    const folder = `workspaces/a/derived/${fileId}/p2`;
    expect(store.getObjectToFile).toHaveBeenCalledWith(KEY(), expect.any(String));
    expect(store.putObjectFromFile.mock.calls.map(([key, , type]) => [key, type])).toEqual([
      [`${folder}/poster.jpg`, "image/jpeg"],
      [`${folder}/proxy.mp4`, "video/mp4"],
    ]);
    expect(new Set(store.putObjectFromFile.mock.calls.map((call) => call[3]))).toEqual(new Set(["private, max-age=31536000, immutable"]));
    expect(await media()).toEqual({
      projectFileId: fileId,
      workspaceId: "a",
      status: "ready",
      posterKey: `${folder}/poster.jpg`,
      proxyKey: `${folder}/proxy.mp4`,
      width: 3840,
      height: 2160,
      durationMs: 4200,
      sizeBytes: 1000,
      attempts: 0,
      claimedUntil: null,
      error: null,
    });
    expect(await usage()).toEqual({ ...before, previewBytes: before.previewBytes + 1000 });
    expect(existsSync(path.join(root, `${fileId}-job`))).toBe(false);
  });

  it("is not made again once it is there", async () => {
    await setMedia({ status: "ready", posterKey: "workspaces/a/derived/x/p1/poster.jpg" });
    const store = storage();
    expect(await run({ store })).toMatchObject({ skipped: true });
    expect(store.getObjectToFile).not.toHaveBeenCalled();
    expect(await media()).toMatchObject({ status: "ready", posterKey: "workspaces/a/derived/x/p1/poster.jpg" });
  });

  it("of a picture is one image", async () => {
    await run({ render: async (_input, outDir) => { await writeFile(path.join(outDir, "poster.jpg"), "p"); return { poster: "poster.jpg", proxy: null, width: 10, height: 20, durationMs: null }; } });
    expect(await media()).toMatchObject({ status: "ready", proxyKey: null, durationMs: null, sizeBytes: 1 });
  });

  it("of a document is unsupported, and nothing is retried", async () => {
    const render = vi.fn<RenderPreview>(() => Promise.reject(new MediaRejectedError("Not a video or a picture.")));
    expect(await run({ render })).toMatchObject({ unsupported: true });
    expect(await media()).toMatchObject({ status: "unsupported", claimedUntil: null, posterKey: null, sizeBytes: 0 });
    expect(await run({ render })).toMatchObject({ skipped: true });
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("that fails says why and may be tried again", async () => {
    const store = storage();
    store.getObjectToFile.mockRejectedValueOnce(new Error("no such object"));
    await expect(run({ store })).rejects.toThrow("no such object");
    expect(await media()).toMatchObject({ status: "failed", error: "no such object", claimedUntil: null, attempts: 1 });
    await run({ store });
    expect(await media()).toMatchObject({ status: "ready", error: null, attempts: 0 });
  });

  it("that fails half way leaves nothing in storage", async () => {
    const store = storage();
    store.putObjectFromFile.mockImplementation(async (key) => {
      if (key.endsWith(".mp4")) throw new Error("the line dropped");
      stored.add(key);
      return undefined;
    });
    await expect(run({ store })).rejects.toThrow("the line dropped");
    expect([...stored]).toEqual([]);
    expect(await media()).toMatchObject({ status: "failed", posterKey: null });
  });

  it("of a file deleted meanwhile leaves nothing in storage", async () => {
    const render: RenderPreview = async (input, outDir) => {
      await db().delete(projectFiles).where(eq(projectFiles.id, fileId));
      return rendered(input, outDir);
    };
    await run({ render });
    expect([...stored]).toEqual([]);
  });

  it("whose lease another start took over leaves that one's work alone", async () => {
    const store = storage();
    store.putObjectFromFile.mockImplementation(async (key) => {
      stored.add(key);
      await setMedia({ attempts: 2 });
      throw new Error("the line dropped");
    });
    await expect(run({ store })).rejects.toThrow("the line dropped");
    expect([...stored].sort()).toEqual(["poster.jpg", "proxy.mp4"].map((name) => `workspaces/a/derived/${fileId}/p2/${name}`));
    expect(await media()).toMatchObject({ status: "processing", attempts: 2 });
  });

  it("does nothing for a file that is gone", async () => {
    await db().delete(projectFiles).where(eq(projectFiles.id, fileId));
    const store = storage();
    expect(await run({ store })).toMatchObject({ skipped: true });
    expect(store.getObjectToFile).not.toHaveBeenCalled();
  });
});

describe("a worker that is told to stop", () => {
  it("gives the preview back, with nothing left and nothing counted", async () => {
    const stop = new AbortController();
    const as = job();
    const render: RenderPreview = (_input, _outDir, signal) =>
      new Promise((_, reject) => {
        signal!.addEventListener("abort", () => reject(new Error("killed")));
        stop.abort();
      });
    const processor = createPreviewProcessor({ db: db(), storage: storage() as never, tmpRootDir: root, render, isBusy: async () => false, stopping: stop.signal });
    await expect(processor(as, "token")).rejects.toBeInstanceOf(DelayedError);
    expect(as.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), "token");
    expect(await media()).toMatchObject({ status: "processing", attempts: 0, claimedUntil: null, error: null });
    // Nor is another one begun.
    await expect(processor(job(), "token")).rejects.toBeInstanceOf(DelayedError);
    expect(await media()).toMatchObject({ attempts: 0 });
  });
});

describe("the claim", () => {
  it("is held by one job; the other comes back when the lease would end", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const render = vi.fn<RenderPreview>(async (input, outDir) => { await gate; return rendered(input, outDir); });
    const first = run({ render });
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(1));
    const { claimedUntil } = (await media())!;
    expect(claimedUntil!.getTime()).toBeGreaterThan(Date.now() + PREVIEW_LEASE_MS / 2);
    const second = job();
    await expect(run({ render, as: second })).rejects.toBeInstanceOf(DelayedError);
    expect(second.moveToDelayed.mock.calls[0]![0]).toBeGreaterThanOrEqual(claimedUntil!.getTime());
    open();
    await first;
    expect(render).toHaveBeenCalledTimes(1);
    expect(await media()).toMatchObject({ status: "ready" });
  });

  it("of two jobs at the same moment goes to one", async () => {
    const render = vi.fn<RenderPreview>(async (input, outDir) => { await new Promise((r) => setTimeout(r, 100)); return rendered(input, outDir); });
    const { pool } = database.runtime;
    const holder = await pool.connect();
    let both!: Promise<PromiseSettledResult<unknown>[]>;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM project_file_media WHERE project_file_id = $1 FOR UPDATE", [fileId]);
      both = Promise.allSettled([run({ render }), run({ render, as: { ...job(), id: "other" } })]);
      await vi.waitFor(async () => {
        const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        expect(rows[0].n).toBe(2);
      }, 5_000);
    } finally {
      await holder.query("COMMIT");
      holder.release();
    }
    const results = await both;
    expect(render).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("is taken over once its lease has ended", async () => {
    await setMedia({ status: "processing", attempts: 1, claimedUntil: new Date(Date.now() - 1) });
    await run();
    expect(await media()).toMatchObject({ status: "ready" });
  });

  it(`is given up after ${MAX_PREVIEW_ATTEMPTS} starts that never finished`, async () => {
    await setMedia({ status: "processing", attempts: MAX_PREVIEW_ATTEMPTS, claimedUntil: new Date(Date.now() - 1) });
    const store = storage();
    const alert = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await run({ store })).toMatchObject({ skipped: true });
    alert.mockRestore();
    expect(store.getObjectToFile).not.toHaveBeenCalled();
    expect(await media()).toMatchObject({ status: "failed", error: expect.stringContaining("gave up") });
  });
});

describe("another workspace", () => {
  it.each([
    ["a key of workspace b", "workspaces/b/uploads/s/original"],
    ["a way out of the folder", "workspaces/a/../b/uploads/s/original"],
    ["an encoded way out", "workspaces/a/%2e%2e/b/original"],
  ])("never reads %s", async (_name, objectKey) => {
    await db().update(projectFiles).set({ objectKey }).where(eq(projectFiles.id, fileId));
    const store = storage();
    await run({ store });
    expect(store.getObjectToFile).not.toHaveBeenCalled();
    expect(store.putObjectFromFile).not.toHaveBeenCalled();
    expect(await media()).toMatchObject({ status: "failed", error: expect.stringContaining("not in this workspace") });
  });

  it("never finds this one's file", async () => {
    const store = storage();
    expect(await run({ store, as: job({ workspaceId: "b" }) })).toMatchObject({ skipped: true });
    expect(store.getObjectToFile).not.toHaveBeenCalled();
    expect(await media()).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("is not reachable through an id that is a path", async () => {
    const store = storage();
    expect(await run({ store, as: job({ projectFileId: "../../b" }) })).toMatchObject({ skipped: true });
    expect(store.getObjectToFile).not.toHaveBeenCalled();
  });
});

describe("priority", () => {
  it("waits while a video is being transcoded, without using up an attempt", async () => {
    const waiting = job();
    const store = storage();
    await expect(run({ store, as: waiting, isBusy: async () => true })).rejects.toBeInstanceOf(DelayedError);
    expect(waiting.moveToDelayed).toHaveBeenCalledOnce();
    expect(store.getObjectToFile).not.toHaveBeenCalled();
    expect(await media()).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("however long it has waited: two encodes do not fit in the container", async () => {
    const waiting = job({ timestamp: Date.now() - 24 * 60 * 60_000 });
    await expect(run({ as: waiting, isBusy: async () => true })).rejects.toBeInstanceOf(DelayedError);
    expect(waiting.moveToDelayed).toHaveBeenCalledOnce();
    expect(await media()).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("steps aside for a transcode that began after it looked at the queue", async () => {
    const slot = createMediaSlot();
    let finish!: () => void;
    const transcode = slot.run(() => new Promise<void>((resolve) => (finish = resolve)));
    await expect(run({ slot })).rejects.toBeInstanceOf(DelayedError);
    expect(await media()).toMatchObject({ status: "pending", attempts: 0 });
    finish();
    await transcode;
    await run({ slot });
    expect(await media()).toMatchObject({ status: "ready" });
  });

  it("holds a transcode back until it is done", async () => {
    const slot = createMediaSlot();
    const order: string[] = [];
    const render: RenderPreview = async (input, outDir) => {
      order.push("preview starts");
      void slot.run(async () => void order.push("transcode"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      order.push("preview ends");
      return rendered(input, outDir);
    };
    await run({ slot, render });
    await slot.run(async () => undefined);
    expect(order).toEqual(["preview starts", "preview ends", "transcode"]);
  });
});
