/** Frame images (STORYBOARDS-PLAN §5.3): the signed upload, the quota, and what a frame shows. */
import { randomUUID } from "node:crypto";
import { eq, outboxEvents, projectMemberAssignments, projects, storyboardImages, storyboards, workspaces } from "@repo/db/testing";
import { sumBilledStorageByWorkspace } from "@repo/db/lookups";
import { STORYBOARD_IMAGE_MAX_BYTES } from "@repo/shared";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle, stopHarness } from "../test/fixtures.js";
import { as, memberOf, startHierarchyHarnessWith, type Who } from "../test/hierarchy-harness.js";

const storage = createFakeStorage();

beforeAll(async () => {
  await startHierarchyHarnessWith(storage);
  await handle.db.insert(projects).values({ id: "p-in", workspaceId: "a", name: "Staffed", clientId: "client-a" });
  await handle.db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId: "a", projectId: "p-in", memberId: memberOf("editor") });
}, 120_000);
afterAll(stopHarness);

type Answer = { statusCode: number; json: () => unknown; body: string };
const statusAnd = (answer: Answer) => [answer.statusCode, (answer.json() as { code?: string }).code];
const ok = <T>(answer: Answer, status = 200): T => {
  expect(answer.statusCode, answer.body).toBe(status);
  return answer.json() as T;
};
type Image = { id: string; status: string; displayUrl: string | null; thumbUrl: string | null };

const newBoard = async () => ok<{ storyboard: { id: string } }>(await as("pm", "POST", "/projects/p-in/storyboards", { title: "Board" }), 201).storyboard;
const start = (boardId: string, body: object = { contentType: "image/png", size: 100 }, who: Who = "editor") =>
  as(who, "POST", `/storyboards/${boardId}/images`, body);
const started = async (boardId: string) => ok<{ image: Image; uploadUrl: string }>(await start(boardId), 201);
const complete = (boardId: string, imageId: string, who: Who = "editor") => as(who, "POST", `/storyboards/${boardId}/images/${imageId}/complete`);
const rowOf = async (id: string) => (await handle.db.select().from(storyboardImages).where(eq(storyboardImages.id, id)))[0]!;
const eventsOf = async (imageId: string) =>
  (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "storyboard.image_uploaded"))).filter((event) => (event.payload as { imageId: string }).imageId === imageId);

describe("uploading a frame image", () => {
  it("signs one PUT of the declared size, and asks the worker once it is in", async () => {
    const board = await newBoard();
    const { image, uploadUrl } = await started(board.id);
    expect(image).toMatchObject({ status: "uploading", displayUrl: null, thumbUrl: null });
    const key = `workspaces/a/storyboards/${board.id}/${image.id}/original`;
    expect(uploadUrl).toContain(`key=${encodeURIComponent(key)}`);
    expect(uploadUrl).toContain("length=100");

    // Nothing there yet, then another size than was counted.
    expect(statusAnd(await complete(board.id, image.id))).toEqual([422, "IMAGE_REJECTED"]);
    storage.finalize(key, { contentLength: 101 });
    expect(statusAnd(await complete(board.id, image.id))).toEqual([422, "IMAGE_REJECTED"]);
    expect(await eventsOf(image.id)).toHaveLength(0);
    storage.finalize(key, { contentLength: 100 });
    ok(await complete(board.id, image.id));
    expect((await eventsOf(image.id)).map((event) => event.payload)).toEqual([{ workspaceId: "a", imageId: image.id }]);
  });

  it("retries a failed one, and leaves a ready one alone", async () => {
    const board = await newBoard();
    const { image } = await started(board.id);
    storage.finalize(`workspaces/a/storyboards/${board.id}/${image.id}/original`, { contentLength: 100 });
    await handle.db.update(storyboardImages).set({ status: "failed" }).where(eq(storyboardImages.id, image.id));
    expect(ok<{ image: Image }>(await complete(board.id, image.id)).image.status).toBe("uploading");
    await handle.db.update(storyboardImages).set({ status: "ready" }).where(eq(storyboardImages.id, image.id));
    expect(ok<{ image: Image }>(await complete(board.id, image.id)).image.status).toBe("ready");
    expect(await eventsOf(image.id)).toHaveLength(1);
  });

  it("refuses other types, sizes over the limit, and those who may not change the board", async () => {
    const board = await newBoard();
    for (const body of [{ contentType: "image/svg+xml", size: 1 }, { contentType: "image/gif", size: 1 }, { contentType: "image/png", size: STORYBOARD_IMAGE_MAX_BYTES + 1 }, { contentType: "image/png", size: 0 }]) {
      expect((await start(board.id, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await start(board.id, undefined, "client")).statusCode).toBe(403);
    expect((await start(board.id, undefined, "writer")).statusCode).toBe(404);
  });

  it("counts towards the quota from the start, and a project's storage", async () => {
    const board = await newBoard();
    const [before] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
    await handle.db.update(workspaces).set({ planConfig: { ...before!.planConfig, storageQuotaBytes: 0, overageEnabled: false } }).where(eq(workspaces.id, "a"));
    try {
      expect(statusAnd(await start(board.id))).toEqual([413, "QUOTA_EXCEEDED"]);
    } finally {
      await handle.db.update(workspaces).set({ planConfig: before!.planConfig }).where(eq(workspaces.id, "a"));
    }
  });
});

describe("what an image costs", () => {
  it("is in the workspace's one storage number from the moment it is signed for", async () => {
    const board = await newBoard();
    const billed = async () => (await sumBilledStorageByWorkspace(handle.db, ["a"]))[0]?.billedBytes ?? 0;
    const before = await billed();
    await started(board.id);
    expect((await billed()) - before).toBe(100);
  });
});

describe("an image on a frame", () => {
  it("is one of its own board, shown by its renditions and never by the upload", async () => {
    const [board, other] = [await newBoard(), await newBoard()];
    const [mine, foreign] = [await started(board.id), await started(other.id)];
    const add = (imageId: string) => as("editor", "POST", `/storyboards/${board.id}/frames`, { imageId });
    expect(statusAnd(await add(foreign.image.id))).toEqual([404, "IMAGE_NOT_FOUND"]);
    const { frame } = ok<{ frame: { id: string; image: Image } }>(await add(mine.image.id), 201);
    expect(frame.image).toMatchObject({ id: mine.image.id, status: "uploading", displayUrl: null });
    expect(statusAnd(await as("editor", "PATCH", `/storyboards/${board.id}/frames/${frame.id}`, { imageId: foreign.image.id, expectedRowVersion: 0 }))).toEqual([404, "IMAGE_NOT_FOUND"]);

    await handle.db
      .update(storyboardImages)
      .set({ status: "ready", displayObjectKey: "workspaces/a/storyboards/x/y/display.webp", thumbObjectKey: "workspaces/a/storyboards/x/y/thumb.webp" })
      .where(eq(storyboardImages.id, mine.image.id));
    const listed = await as("editor", "GET", `/storyboards/${board.id}/frames`);
    const { frames } = ok<{ frames: { image: Image }[] }>(listed);
    expect(frames[0]!.image.displayUrl).toContain("display.webp");
    expect(frames[0]!.image.thumbUrl).toContain("thumb.webp");
    expect(listed.body).not.toContain("original");
    expect((await rowOf(mine.image.id)).status).toBe("ready");
    expect((await handle.db.select().from(storyboards).where(eq(storyboards.id, board.id)))[0]!.deletedAt).toBeNull();
  });
});
