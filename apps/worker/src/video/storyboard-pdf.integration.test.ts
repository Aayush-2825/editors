/** The PDF of a published version: what goes in for whom, and that it goes when its day is over. */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import {
  eq,
  deliverables,
  projectMemberAssignments,
  projects,
  scripts,
  storyboardExports,
  storyboardImages,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  storyboardFrames,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db";
import { createTestDatabase, waitForLockWaits, type TestDatabase } from "@repo/db/testing";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runPurge } from "../purge/purge-worker.js";
import { createStoryboardExportProcessor } from "./storyboard-pdf.js";
import { createFakeStorage } from "@repo/storage/testing";

let database: TestDatabase;
let tmp: string;
const [board, frame, image, version, task] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const stored = new Map<string, Buffer>();
const storage = {
  async getObjectToFile(key: string, to: string) {
    const body = stored.get(key);
    if (!body) throw new Error("NoSuchKey");
    await writeFile(to, body);
  },
  async putObjectFromFile(key: string, from: string) {
    stored.set(key, await readFile(from));
    if (putFails) throw new Error("SlowDown");
  },
  async deleteObjects(keys: string[]) {
    for (const key of keys) stored.delete(key);
  },
};
/** While set, the store takes the file and then answers with an error. */
let putFails = false;

beforeAll(async () => {
  database = await createTestDatabase("storyboard_pdf");
  tmp = await mkdtemp(path.join(tmpdir(), "p5a-pdf-"));
  const { db } = database.migrator;
  await db.insert(users).values(["u", "ed", "gone"].map((id) => ({ id, name: id, email: `${id}@example.test` })));
  await db.insert(workspaces).values({ id: "w", name: "W", slug: "w" });
  await db.insert(projects).values({ id: "p", workspaceId: "w", name: "P" });
  await db.insert(workspaceMembers).values([
    { id: "m-u", workspaceId: "w", userId: "u", role: "agency_owner" },
    { id: "m-ed", workspaceId: "w", userId: "ed", role: "editor" },
  ]);
  await db.insert(projectMemberAssignments).values({ id: "pma", workspaceId: "w", projectId: "p", memberId: "m-ed" });
  await db.insert(workflowStatuses).values({ id: "s", workspaceId: "w", label: "s", systemCategory: "in_progress", position: 1 });
  await db.insert(tasks).values({ id: task, workspaceId: "w", projectId: "p", statusId: "s", title: "SecretTask", position: "a0" });
  await db.insert(storyboards).values({ id: board, workspaceId: "w", projectId: "p", title: "Opening" });
  const displayObjectKey = `workspaces/w/storyboards/${board}/${image}/display.webp`;
  stored.set(displayObjectKey, await sharp({ create: { width: 160, height: 90, channels: 3, background: "#c33" } }).webp().toBuffer());
  await db.insert(storyboardImages).values({ id: image, workspaceId: "w", storyboardId: board, originalObjectKey: `workspaces/w/storyboards/${board}/${image}/original`, displayObjectKey, sizeBytes: 1, status: "ready" });
  await db.insert(storyboardFrames).values({ id: frame, workspaceId: "w", storyboardId: board, position: "a0", notes: "SecretNote" });
  await db.insert(storyboardVersions).values({ id: version, workspaceId: "w", storyboardId: board, versionNumber: 1, title: "Opening", aspectRatio: "16:9", label: "v1", publishedById: "u" });
  await db.insert(storyboardVersionFrames).values({ workspaceId: "w", storyboardId: board, storyboardVersionId: version, frameId: frame, ordinal: 0, shotNumber: "7", caption: "DoorOpens", imageId: image, taskId: task });

  // Three more frames: a script for the whole team, one shared with nobody, and a video since deleted.
  const [open, secret, video] = [randomUUID(), randomUUID(), randomUUID()];
  await db.insert(scripts).values([
    { id: open, workspaceId: "w", projectId: "p", title: "OpenScript" },
    { id: secret, workspaceId: "w", projectId: "p", title: "HiddenScript", visibility: "restricted" },
  ]);
  await db.insert(deliverables).values({ id: video, workspaceId: "w", projectId: "p", name: "BinnedVideo", deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) });
  for (const [ordinal, link] of [{ scriptId: open }, { scriptId: secret }, { deliverableId: video }].entries()) {
    const id = randomUUID();
    await db.insert(storyboardFrames).values({ id, workspaceId: "w", storyboardId: board, position: `b${ordinal}` });
    await db.insert(storyboardVersionFrames).values({ workspaceId: "w", storyboardId: board, storyboardVersionId: version, frameId: id, ordinal: ordinal + 1, shotNumber: "", caption: "", ...link });
  }
}, 90_000);
afterAll(async () => {
  await database?.drop();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const rowOf = async (id: string) => (await database.migrator.db.select().from(storyboardExports).where(eq(storyboardExports.id, id)))[0];

async function make(audience: "internal" | "client", layout = 4, expiresAt = new Date(Date.now() + 60_000), requestedById: string | null = "u") {
  const id = randomUUID();
  await database.migrator.db.insert(storyboardExports).values({ id, workspaceId: "w", storyboardId: board, storyboardVersionId: version, audience, layout, expiresAt, requestedById });
  const processor = createStoryboardExportProcessor({ db: database.runtime.db, storage, tmpRootDir: tmp });
  await processor({ id, data: { workspaceId: "w", exportId: id }, attemptsMade: 0, opts: { attempts: 3 } });
  return id;
}

/** The words on the pages: the streams unpacked and their hex strings read. */
function textOf(pdf: Buffer): string {
  const source = pdf.toString("latin1");
  let text = "";
  for (const match of source.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let body: string;
    try {
      body = inflateSync(Buffer.from(match[1]!, "latin1")).toString("latin1");
    } catch {
      continue;
    }
    for (const line of body.split("\n")) {
      text += [...line.matchAll(/<([0-9a-fA-F]+)>/g)].map((hex) => Buffer.from(hex[1]!, "hex").toString("latin1")).join("") + "\n";
    }
  }
  return text;
}

describe("board exports", () => {
  it("is a PDF with the frame's picture, shot and caption, and the team's names the task", async () => {
    const row = (await rowOf(await make("internal")))!;
    expect(row.status).toBe("ready");
    const pdf = stored.get(row.objectKey!)!;
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.toString("latin1")).toContain("/DCTDecode");
    const text = textOf(pdf);
    for (const shown of ["Opening - v1", "Shot 7", "DoorOpens", "Task: SecretTask"]) expect(text).toContain(shown);
    expect(text).not.toContain("SecretNote");
  });

  const linkedNames = async (requestedById: string | null) => {
    const row = (await rowOf(await make("internal", 4, undefined, requestedById)))!;
    return textOf(stored.get(row.objectKey!)!);
  };

  it("names only the links the person who asked may open, and nothing deleted", async () => {
    const text = await linkedNames("ed");
    expect(text).toContain("Script: OpenScript");
    expect(text).not.toContain("HiddenScript");
    expect(text).not.toContain("BinnedVideo");
    expect(await linkedNames("u")).not.toContain("BinnedVideo");
  });

  it.each([null, "gone"])("names no link when whoever asked is %s", async (requestedById) => {
    const text = await linkedNames(requestedById);
    expect(text).toContain("DoorOpens");
    for (const name of ["OpenScript", "HiddenScript", "SecretTask", "BinnedVideo"]) expect(text).not.toContain(name);
  });

  it.each([1, 4, 6])("the client's names no task and carries no note, %i a page", async (layout) => {
    const row = (await rowOf(await make("client", layout)))!;
    const text = textOf(stored.get(row.objectKey!)!);
    expect(text).toContain("DoorOpens");
    expect(text).not.toContain("Secret");
  });

  const keyOf = (id: string) => `workspaces/w/storyboards/${board}/exports/${id}.pdf`;
  async function failing(attemptsMade: number, during?: (id: string) => Promise<unknown>) {
    const id = randomUUID();
    await database.migrator.db.insert(storyboardExports).values({ id, workspaceId: "w", storyboardId: board, storyboardVersionId: version, audience: "client", layout: 4, expiresAt: new Date(Date.now() + 60_000), requestedById: null });
    // What another delivery does while this one is still reading, before it takes the row.
    const read = storage.getObjectToFile;
    if (during) storage.getObjectToFile = async (key, to) => {
      await read(key, to);
      await during(id);
      throw new Error("SlowDown");
    };
    putFails = true;
    try {
      const processor = createStoryboardExportProcessor({ db: database.runtime.db, storage, tmpRootDir: tmp });
      await expect(processor({ id, data: { workspaceId: "w", exportId: id }, attemptsMade, opts: { attempts: 3 } })).rejects.toThrow("SlowDown");
    } finally {
      putFails = false;
      storage.getObjectToFile = read;
    }
    return id;
  }

  it("leaves no file behind after the last attempt, and waits for it before that", async () => {
    const early = await failing(0);
    expect(stored.has(keyOf(early))).toBe(true);
    const last = await failing(2);
    expect((await rowOf(last))!.status).toBe("failed");
    expect(stored.has(keyOf(last))).toBe(false);
  });

  it("keeps the file when another delivery finished it meanwhile", async () => {
    const id = await failing(2, async (at) => {
      stored.set(keyOf(at), Buffer.from("kept"));
      await database.migrator.db.update(storyboardExports).set({ status: "ready", objectKey: keyOf(at) }).where(eq(storyboardExports.id, at));
    });
    expect((await rowOf(id))!.status).toBe("ready");
    expect(stored.has(keyOf(id))).toBe(true);
  });

  /** A late delivery on its last attempt that cannot write, and a good one, on the same export. */
  async function pair() {
    const id = randomUUID();
    await database.migrator.db.insert(storyboardExports).values({ id, workspaceId: "w", storyboardId: board, storyboardVersionId: version, audience: "client", layout: 4, expiresAt: new Date(Date.now() + 60_000), requestedById: null });
    const start = (store: typeof storage, attemptsMade: number) =>
      createStoryboardExportProcessor({ db: database.runtime.db, storage: store, tmpRootDir: tmp })({ id: `${id}-${attemptsMade}`, data: { workspaceId: "w", exportId: id }, attemptsMade, opts: { attempts: 3 } });
    const unreadable = { ...storage, getObjectToFile: async () => Promise.reject(new Error("SlowDown")) };
    return { id, start, unreadable };
  }
  /** Until the other delivery is done or is waiting for this one. */
  const settledOrWaiting = (other: Promise<unknown>) => Promise.race([other.catch(() => undefined), waitForLockWaits(database.runtime.pool, 1).catch(() => undefined)]);

  it("keeps the file when a late delivery fails after a good one uploaded it", async () => {
    const { id, start, unreadable } = await pair();
    let late: Promise<unknown> | undefined;
    const good = {
      ...storage,
      async putObjectFromFile(key: string, from: string) {
        await storage.putObjectFromFile(key, from);
        late = start(unreadable, 2);
        await settledOrWaiting(late);
      },
    };
    await start(good, 0);
    await expect(late).rejects.toThrow("SlowDown");
    expect((await rowOf(id))!.status).toBe("ready");
    expect(stored.has(keyOf(id))).toBe(true);
  });

  it("keeps the file when a good delivery arrives while a late one is removing it", async () => {
    const { id, start, unreadable } = await pair();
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
    expect((await rowOf(id))!.status).toBe("ready");
    expect(stored.has(keyOf(id))).toBe(true);
  });

  it("is purged with the file a failed attempt may have left under its key", async () => {
    const id = await failing(0);
    await database.migrator.db.update(storyboardExports).set({ status: "failed", expiresAt: new Date(Date.now() - 1000) }).where(eq(storyboardExports.id, id));
    const fake = createFakeStorage();
    expect((await runPurge(database.runtime.db, fake)).failed).toBe(0);
    expect(await rowOf(id)).toBeUndefined();
    expect(fake.deleted).toContain(keyOf(id));
  });

  it("is not made after its day, and the purge takes the file and the row", async () => {
    const late = await make("internal", 4, new Date(Date.now() - 1000));
    expect((await rowOf(late))!.status).toBe("pending");
    const id = await make("internal");
    const { objectKey } = (await rowOf(id))!;
    await database.migrator.db.update(storyboardExports).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(storyboardExports.id, id));
    const fake = createFakeStorage();
    expect((await runPurge(database.runtime.db, fake)).failed).toBe(0);
    expect(await rowOf(id)).toBeUndefined();
    expect(await rowOf(late)).toBeUndefined();
    expect(fake.deleted).toContain(objectKey);
  });
});
