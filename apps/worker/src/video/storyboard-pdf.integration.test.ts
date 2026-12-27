/** The PDF of a published version: what goes in for whom, and that it goes when its day is over. */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import {
  eq,
  projects,
  storyboardExports,
  storyboardImages,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  storyboardFrames,
  tasks,
  users,
  workflowStatuses,
  workspaces,
} from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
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
  },
};

beforeAll(async () => {
  database = await createTestDatabase("storyboard_pdf");
  tmp = await mkdtemp(path.join(tmpdir(), "p5a-pdf-"));
  const { db } = database.migrator;
  await db.insert(users).values({ id: "u", name: "U", email: "u@example.test" });
  await db.insert(workspaces).values({ id: "w", name: "W", slug: "w" });
  await db.insert(projects).values({ id: "p", workspaceId: "w", name: "P" });
  await db.insert(workflowStatuses).values({ id: "s", workspaceId: "w", label: "s", systemCategory: "in_progress", position: 1 });
  await db.insert(tasks).values({ id: task, workspaceId: "w", projectId: "p", statusId: "s", title: "SecretTask", position: "a0" });
  await db.insert(storyboards).values({ id: board, workspaceId: "w", projectId: "p", title: "Opening" });
  const displayObjectKey = `workspaces/w/storyboards/${board}/${image}/display.webp`;
  stored.set(displayObjectKey, await sharp({ create: { width: 160, height: 90, channels: 3, background: "#c33" } }).webp().toBuffer());
  await db.insert(storyboardImages).values({ id: image, workspaceId: "w", storyboardId: board, originalObjectKey: `workspaces/w/storyboards/${board}/${image}/original`, displayObjectKey, sizeBytes: 1, status: "ready" });
  await db.insert(storyboardFrames).values({ id: frame, workspaceId: "w", storyboardId: board, position: "a0", notes: "SecretNote" });
  await db.insert(storyboardVersions).values({ id: version, workspaceId: "w", storyboardId: board, versionNumber: 1, title: "Opening", aspectRatio: "16:9", label: "v1", publishedById: "u" });
  await db.insert(storyboardVersionFrames).values({ workspaceId: "w", storyboardId: board, storyboardVersionId: version, frameId: frame, ordinal: 0, shotNumber: "7", caption: "DoorOpens", imageId: image, taskId: task });
}, 90_000);
afterAll(async () => {
  await database?.drop();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const rowOf = async (id: string) => (await database.migrator.db.select().from(storyboardExports).where(eq(storyboardExports.id, id)))[0];

async function make(audience: "internal" | "client", layout = 4, expiresAt = new Date(Date.now() + 60_000)) {
  const id = randomUUID();
  await database.migrator.db.insert(storyboardExports).values({ id, workspaceId: "w", storyboardId: board, storyboardVersionId: version, audience, layout, expiresAt });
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

  it.each([1, 4, 6])("the client's names no task and carries no note, %i a page", async (layout) => {
    const row = (await rowOf(await make("client", layout)))!;
    const text = textOf(stored.get(row.objectKey!)!);
    expect(text).toContain("DoorOpens");
    expect(text).not.toContain("Secret");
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
