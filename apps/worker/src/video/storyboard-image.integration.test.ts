/** The renditions of a frame image: judged by its bytes, and shown without the upload's metadata. */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, projects, storyboardFrames, storyboardImages, storyboards, users, workspaces } from "@repo/db";
import { createTestDatabase, waitForLockWaits, type TestDatabase } from "@repo/db/testing";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeStorage } from "@repo/storage/testing";
import { runPurge } from "../purge/purge-worker.js";
import { createStoryboardImageProcessor } from "./storyboard-image.js";

let database: TestDatabase;
let tmp: string;
const board = randomUUID();
const stored = new Map<string, Buffer>();
const storage = {
  async getObjectToFile(key: string, to: string) {
    const body = stored.get(key);
    if (!body) throw new Error("NoSuchKey");
    await writeFile(to, body);
  },
  async putObjectFromFile(key: string, from: string) {
    if (refused && key.endsWith(refused)) throw new Error("SlowDown");
    stored.set(key, await readFile(from));
  },
  async deleteObjects(keys: string[]) {
    for (const key of keys) stored.delete(key);
  },
};
/** The end of a key the store will not take, while a test sets it. */
let refused = "";

beforeAll(async () => {
  database = await createTestDatabase("storyboard_image");
  tmp = await mkdtemp(path.join(tmpdir(), "p5a-image-"));
  const { db } = database.migrator;
  await db.insert(users).values({ id: "u", name: "U", email: "u@example.test" });
  await db.insert(workspaces).values({ id: "w", name: "W", slug: "w" });
  await db.insert(projects).values({ id: "p", workspaceId: "w", name: "P" });
  await db.insert(storyboards).values({ id: board, workspaceId: "w", projectId: "p", title: "B" });
}, 90_000);
afterAll(async () => {
  await database?.drop();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const rowOf = async (id: string) => (await database.migrator.db.select().from(storyboardImages).where(eq(storyboardImages.id, id)))[0]!;

async function run(body: Buffer | null, attemptsMade = 0) {
  const id = randomUUID();
  const key = `workspaces/w/storyboards/${board}/${id}/original`;
  if (body) stored.set(key, body);
  await database.migrator.db.insert(storyboardImages).values({ id, workspaceId: "w", storyboardId: board, originalObjectKey: key, sizeBytes: body?.length || 1 });
  const processor = createStoryboardImageProcessor({ db: database.runtime.db, storage, tmpRootDir: tmp });
  const process = () => processor({ id, data: { workspaceId: "w", imageId: id }, attemptsMade, opts: { attempts: 3 } });
  return { id, process };
}

const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#c33" } });

describe("frame image renditions", () => {
  it("writes a 1600px display and a 320px thumbnail that carry no camera or GPS data, upright", async () => {
    const source = await picture(3000, 2000)
      .withExif({ IFD0: { Make: "Canon", Copyright: "secret-owner" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" } })
      // Orientation 6: the camera was held upright.
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect((await sharp(source).metadata()).exif).toBeDefined();

    const { id, process } = await run(source);
    await process();
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "ready", width: 1067, height: 1600 });
    for (const [key, edge] of [[row.displayObjectKey!, 1600], [row.thumbObjectKey!, 320]] as const) {
      const bytes = stored.get(key)!;
      const meta = await sharp(bytes).metadata();
      expect([meta.format, Math.max(meta.width!, meta.height!), meta.exif, meta.xmp]).toEqual(["webp", edge, undefined, undefined]);
      expect(bytes.includes("secret-owner")).toBe(false);
    }
  });

  it("does not enlarge a small one", async () => {
    const { id, process } = await run(await picture(100, 50).png().toBuffer());
    await process();
    expect(await rowOf(id)).toMatchObject({ status: "ready", width: 100, height: 50 });
  });

  it.each([
    ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')],
    ["a GIF", Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64")],
    ["not an image", Buffer.from("MZ this is a program")],
  ])("fails %s, whatever it was declared as", async (_name, body) => {
    const { id, process } = await run(body);
    expect(await process()).toMatchObject({ rejected: true });
    expect(await rowOf(id)).toMatchObject({ status: "failed", displayObjectKey: null });
  });

  it("fails one with more pixels than it may decode", async () => {
    const { id, process } = await run(await sharp({ create: { width: 8000, height: 7000, channels: 3, background: "#000" } }).png().toBuffer());
    await process();
    expect((await rowOf(id)).status).toBe("failed");
  }, 30_000);

  it("keeps trying while storage fails, and says failed after the last attempt", async () => {
    const early = await run(null, 0);
    await expect(early.process()).rejects.toThrow("NoSuchKey");
    expect((await rowOf(early.id)).status).toBe("uploading");
    const last = await run(null, 2);
    await expect(last.process()).rejects.toThrow("NoSuchKey");
    expect((await rowOf(last.id)).status).toBe("failed");
  });
});

describe("a rendition that could not be written whole", () => {
  const renditions = (id: string) => [...stored.keys()].filter((key) => key.includes(`${id}/`) && key.endsWith(".webp"));

  it("leaves no object behind after the last attempt, and waits for it before that", async () => {
    refused = "thumb.webp";
    try {
      const source = await picture(100, 50).png().toBuffer();
      const early = await run(source, 0);
      await expect(early.process()).rejects.toThrow("SlowDown");
      expect(renditions(early.id)).toHaveLength(1);
      const last = await run(source, 2);
      await expect(last.process()).rejects.toThrow("SlowDown");
      expect((await rowOf(last.id)).status).toBe("failed");
      expect(renditions(last.id)).toEqual([]);
    } finally {
      refused = "";
    }
  });
});

describe("a late retry beside a delivery that finished", () => {
  it("fails without taking the renditions of an image that is ready", async () => {
    const source = await picture(100, 50).png().toBuffer();
    const late = await run(source, 2);
    const keys = ["display.webp", "thumb.webp"].map((name) => `workspaces/w/storyboards/${board}/${late.id}/${name}`);
    const read = storage.getObjectToFile;
    // The other delivery writes its renditions and settles while this one is still reading.
    storage.getObjectToFile = async () => {
      for (const key of keys) stored.set(key, Buffer.from("kept"));
      await database.migrator.db.update(storyboardImages).set({ status: "ready", displayObjectKey: keys[0]!, thumbObjectKey: keys[1]! }).where(eq(storyboardImages.id, late.id));
      throw new Error("SlowDown");
    };
    try {
      await expect(late.process()).rejects.toThrow("SlowDown");
    } finally {
      storage.getObjectToFile = read;
    }
    expect((await rowOf(late.id)).status).toBe("ready");
    expect(keys.filter((key) => stored.has(key))).toEqual(keys);
  });
});

describe("two live deliveries of one image", () => {
  /** A late delivery on its last attempt that cannot read the upload, and a good one, on the same row. */
  async function pair() {
    const source = await picture(100, 50).png().toBuffer();
    const { id } = await run(source);
    const keys = ["display.webp", "thumb.webp"].map((name) => `workspaces/w/storyboards/${board}/${id}/${name}`);
    const start = (store: typeof storage, attemptsMade: number) =>
      createStoryboardImageProcessor({ db: database.runtime.db, storage: store, tmpRootDir: tmp })({ id: `${id}-${attemptsMade}`, data: { workspaceId: "w", imageId: id }, attemptsMade, opts: { attempts: 3 } });
    const unreadable = { ...storage, getObjectToFile: async () => Promise.reject(new Error("SlowDown")) };
    return { id, keys, start, unreadable };
  }
  /** Until the other delivery is done or is waiting for this one. */
  const settledOrWaiting = (other: Promise<unknown>) => Promise.race([other.catch(() => undefined), waitForLockWaits(database.runtime.pool, 1).catch(() => undefined)]);
  const bothThere = async (id: string, keys: string[]) => {
    expect((await rowOf(id)).status).toBe("ready");
    expect(keys.filter((key) => stored.has(key))).toEqual(keys);
  };

  it("keeps the renditions when the late one fails after the good one uploaded them", async () => {
    const { id, keys, start, unreadable } = await pair();
    let late: Promise<unknown> | undefined;
    const good = {
      ...storage,
      async putObjectFromFile(key: string, from: string) {
        await storage.putObjectFromFile(key, from);
        if (key !== keys[1]) return;
        late = start(unreadable, 2);
        await settledOrWaiting(late);
      },
    };
    await start(good, 0);
    await expect(late).rejects.toThrow("SlowDown");
    await bothThere(id, keys);
  });

  it("keeps the renditions when the good one arrives while the late one is removing them", async () => {
    const { id, keys, start, unreadable } = await pair();
    let good: Promise<unknown> | undefined;
    const late = {
      ...unreadable,
      async deleteObjects(gone: string[]) {
        good = start(storage, 0);
        await settledOrWaiting(good);
        await storage.deleteObjects(gone);
      },
    };
    await expect(start(late, 2)).rejects.toThrow("SlowDown");
    await good;
    await bothThere(id, keys);
  });
});

describe("the purge and frame images", () => {
  const add = async (boardId: string, status: "uploading" | "ready" | "failed", createdAt: Date) => {
    const id = randomUUID();
    const originalObjectKey = `workspaces/w/storyboards/${boardId}/${id}/original`;
    await database.migrator.db.insert(storyboardImages).values({ id, workspaceId: "w", storyboardId: boardId, originalObjectKey, sizeBytes: 1, status, createdAt });
    return { id, originalObjectKey };
  };
  const left = async () => new Set((await database.migrator.db.select({ id: storyboardImages.id }).from(storyboardImages)).map((row) => row.id));

  it("drops an upload nobody finished after a day, and keeps what a frame shows or is ready", async () => {
    const old = new Date(Date.now() - 2 * 86_400_000);
    const [abandoned, shown, ready, recent] = [await add(board, "uploading", old), await add(board, "failed", old), await add(board, "ready", old), await add(board, "uploading", new Date())];
    await database.migrator.db.insert(storyboardFrames).values({ id: randomUUID(), workspaceId: "w", storyboardId: board, position: "a0", imageId: shown.id });
    const fake = createFakeStorage();
    await runPurge(database.runtime.db, fake);
    const kept = await left();
    expect([abandoned, shown, ready, recent].map((image) => kept.has(image.id))).toEqual([false, true, true, true]);
    const folder = abandoned.originalObjectKey.slice(0, -"original".length);
    expect(fake.deleted).toEqual(expect.arrayContaining([abandoned.originalObjectKey, `${folder}display.webp`, `${folder}thumb.webp`]));
    expect(fake.deleted).not.toContain(shown.originalObjectKey);
  });

  it("takes every object of a purged project's boards", async () => {
    await database.migrator.db.insert(projects).values({ id: "gone", workspaceId: "w", name: "Gone", deletedAt: new Date(), purgeAfter: new Date(Date.now() - 2 * 3_600_000) });
    const boardId = randomUUID();
    await database.migrator.db.insert(storyboards).values({ id: boardId, workspaceId: "w", projectId: "gone", title: "B" });
    const image = await add(boardId, "ready", new Date());
    const display = `workspaces/w/storyboards/${boardId}/${image.id}/display.webp`;
    await database.migrator.db.update(storyboardImages).set({ displayObjectKey: display }).where(eq(storyboardImages.id, image.id));
    await database.migrator.db.insert(storyboardFrames).values({ id: randomUUID(), workspaceId: "w", storyboardId: boardId, position: "a0", imageId: image.id });
    const fake = createFakeStorage();
    expect((await runPurge(database.runtime.db, fake)).failed).toBe(0);
    expect(fake.deleted).toEqual(expect.arrayContaining([image.originalObjectKey, display]));
    expect((await left()).has(image.id)).toBe(false);
  });
});
