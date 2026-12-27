/** Storyboards (STORYBOARDS-PLAN §3–§5): who reaches a board, its frames, their order, the limit and deletion. */
import { randomUUID } from "node:crypto";
import {
  auditLogs,
  eq,
  projectMemberAssignments,
  projects,
  reviewRequests,
  storyboardFrames,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  tasks,
  workflowStatuses,
} from "@repo/db/testing";
import { STORYBOARD_FRAME_LIMIT } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle, stopHarness } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, memberOf, startHierarchyHarness, userIds, WHO, type Who } from "../test/hierarchy-harness.js";
import { queriesOf } from "../test/queries.js";

beforeAll(async () => {
  await startHierarchyHarness();
  await handle.db.insert(projects).values([
    { id: "p-in", workspaceId: "a", name: "Staffed", clientId: "client-a" },
    { id: "p-out", workspaceId: "a", name: "Elsewhere", clientId: "client-a" },
  ]);
  await handle.db.insert(projectMemberAssignments).values(
    (["editor", "writer"] as const).map((who) => ({ id: randomUUID(), workspaceId: "a", projectId: "p-in", memberId: memberOf(who) })),
  );
  const [status] = await handle.db.select().from(workflowStatuses).limit(1);
  await handle.db.insert(tasks).values({ id: randomUUID(), workspaceId: "a", projectId: "p-in", title: "Only mine", statusId: status!.id, position: "a0", assigneeId: userIds.tasked });
}, 120_000);
afterAll(stopHarness);

type Answer = { statusCode: number; json: () => unknown; body: string };
const statusAnd = (answer: Answer) => [answer.statusCode, (answer.json() as { code?: string }).code];
const ok = <T>(answer: Answer, status = 200): T => {
  expect(answer.statusCode, answer.body).toBe(status);
  return answer.json() as T;
};

type Board = { id: string; rowVersion: number; title: string; _perm?: { actions: string[] } };
type Frame = { id: string; caption: string; rowVersion: number };
const newBoard = async (who: Who = "pm", projectId = "p-in") =>
  ok<{ storyboard: Board }>(await as(who, "POST", `/projects/${projectId}/storyboards`, { title: "Cold open" }), 201).storyboard;
const newFrame = async (boardId: string, caption: string, who: Who = "pm") =>
  ok<{ frame: Frame }>(await as(who, "POST", `/storyboards/${boardId}/frames`, { caption }), 201).frame;
const captions = async (boardId: string) =>
  ok<{ frames: Frame[] }>(await as("pm", "GET", `/storyboards/${boardId}/frames`)).frames.map((frame) => frame.caption);
const rowOf = async (id: string) => (await handle.db.select().from(storyboards).where(eq(storyboards.id, id)))[0]!;

/** A published version of the board holding these frames, straight into the database. */
async function published(boardId: string, frameIds: string[]) {
  const versionId = randomUUID();
  await handle.db.insert(storyboardVersions).values({
    id: versionId, workspaceId: "a", storyboardId: boardId, versionNumber: 1, title: "Cold open", aspectRatio: "16:9", label: "v1", publishedById: userIds.pm,
  });
  await handle.db.insert(storyboardVersionFrames).values(
    frameIds.map((frameId, ordinal) => ({ workspaceId: "a", storyboardId: boardId, storyboardVersionId: versionId, frameId, ordinal, shotNumber: "", caption: "" })),
  );
  return versionId;
}

describe("who reaches a board (STORYBOARDS-PLAN §3)", () => {
  const ON_PROJECT: Who[] = ["owner", "pm", "editor", "writer"];

  it.each(WHO)("%s: the list, the board and its frames", async (who) => {
    const board = await newBoard();
    const expected = who === "client" ? 403 : ON_PROJECT.includes(who) ? 200 : 404;
    expect((await as(who, "GET", `/storyboards/${board.id}`)).statusCode).toBe(expected);
    expect((await as(who, "GET", `/storyboards/${board.id}/frames`)).statusCode).toBe(expected);
    expect((await as(who, "POST", `/storyboards/${board.id}/frames`, { caption: "x" })).statusCode).toBe(expected === 200 ? 201 : expected);
    const list = await as(who, "GET", "/projects/p-in/storyboards");
    // A task alone shows its project, and none of its boards.
    expect(list.statusCode).toBe(who === "client" ? 403 : 200);
    if (who === "client") return;
    const body = list.json() as { storyboards: Board[]; _perm: { actions: string[] } };
    expect(body.storyboards.some((each) => each.id === board.id)).toBe(ON_PROJECT.includes(who));
    expect(body._perm.actions).toEqual(ON_PROJECT.includes(who) ? ["create_storyboard"] : []);
  });

  it("an editor makes a board in their project and no other", async () => {
    await newBoard("editor");
    expect((await as("editor", "POST", "/projects/p-out/storyboards", { title: "x" })).statusCode).toBe(404);
    expect((await as("tasked", "POST", "/projects/p-in/storyboards", { title: "x" })).statusCode).toBe(403);
  });

  it("archive, unarchive and delete are the managers'", async () => {
    const board = await newBoard("editor");
    expect((await as("editor", "POST", `/storyboards/${board.id}/archive`, { expectedRowVersion: 0 })).statusCode).toBe(403);
    expect((await as("editor", "DELETE", `/storyboards/${board.id}?expectedRowVersion=0`)).statusCode).toBe(403);
    const archived = ok<{ storyboard: Board }>(await as("pm", "POST", `/storyboards/${board.id}/archive`, { expectedRowVersion: 0 })).storyboard;
    expect(statusAnd(await as("pm", "POST", `/storyboards/${board.id}/frames`, {}))).toEqual([409, "STORYBOARD_ARCHIVED"]);
    expect(statusAnd(await as("pm", "PATCH", `/storyboards/${board.id}`, { title: "y", expectedRowVersion: archived.rowVersion }))).toEqual([409, "STORYBOARD_ARCHIVED"]);
    ok(await as("pm", "POST", `/storyboards/${board.id}/unarchive`, { expectedRowVersion: archived.rowVersion }));
    expect(statusAnd(await as("pm", "DELETE", `/storyboards/${board.id}?expectedRowVersion=0`))).toEqual([409, "STALE_RESOURCE"]);
    ok(await as("pm", "DELETE", `/storyboards/${board.id}?expectedRowVersion=2`));
    expect((await as("pm", "GET", `/storyboards/${board.id}`)).statusCode).toBe(404);
    expect((await rowOf(board.id)).deletedAt).not.toBeNull();
    const audit = await handle.db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.targetId, board.id));
    expect(audit.map((row) => row.action).sort()).toEqual(["storyboard.archived", "storyboard.created", "storyboard.deleted", "storyboard.unarchived"]);
  });

  it("a board that was sent for review is archived, not deleted", async () => {
    const board = await newBoard();
    const frame = await newFrame(board.id, "a");
    const versionId = await published(board.id, [frame.id]);
    await handle.db.insert(reviewRequests).values({
      id: randomUUID(), workspaceId: "a", projectId: "p-in", subjectKind: "storyboard_version", storyboardId: board.id, storyboardVersionId: versionId,
      stage: "internal", status: "approved", statusBefore: "draft", requestedBy: userIds.pm,
    });
    expect(statusAnd(await as("pm", "DELETE", `/storyboards/${board.id}?expectedRowVersion=0`))).toEqual([409, "HAS_REVIEW_HISTORY"]);
    expect((await rowOf(board.id)).deletedAt).toBeNull();
  });
});

describe("frames", () => {
  it("are added at the end, moved between named frames, and refused when the board moved", async () => {
    const board = await newBoard();
    const [a, b, c] = [await newFrame(board.id, "a"), await newFrame(board.id, "b"), await newFrame(board.id, "c")];
    expect(await captions(board.id)).toEqual(["a", "b", "c"]);
    const move = (frame: Frame, afterId: string | null, beforeId: string | null) =>
      as("pm", "POST", `/storyboards/${board.id}/frames/${frame.id}/reorder`, { afterId, beforeId, expectedRowVersion: frame.rowVersion });
    const moved = ok<{ frame: Frame }>(await move(c, a.id, b.id)).frame;
    expect(await captions(board.id)).toEqual(["a", "c", "b"]);
    ok(await move(moved, null, a.id));
    expect(await captions(board.id)).toEqual(["c", "a", "b"]);
    // `b` is below `a`, so `a` cannot be below `b`.
    expect(statusAnd(await move({ ...moved, rowVersion: 2 }, b.id, a.id))).toEqual([409, "NEIGHBOUR_MOVED"]);
    expect(statusAnd(await move({ ...moved, rowVersion: 2 }, randomUUID(), null))).toEqual([409, "NEIGHBOUR_MOVED"]);
    expect(statusAnd(await move(moved, b.id, null))).toEqual([409, "STALE_RESOURCE"]);
  });

  it("keep the order a list would, over 200 random moves", async () => {
    const board = await newBoard();
    const model: Frame[] = [];
    for (const caption of ["1", "2", "3", "4", "5", "6"]) model.push(await newFrame(board.id, caption));
    let seed = 7;
    const next = (bound: number) => (seed = (seed * 48271) % 2147483647) % bound;
    for (let step = 0; step < 200; step++) {
      const [frame] = model.splice(next(model.length), 1);
      const to = next(model.length + 1);
      const answer = await as("pm", "POST", `/storyboards/${board.id}/frames/${frame!.id}/reorder`, {
        afterId: model[to - 1]?.id ?? null, beforeId: model[to]?.id ?? null, expectedRowVersion: frame!.rowVersion,
      });
      model.splice(to, 0, ok<{ frame: Frame }>(answer).frame);
    }
    expect(await captions(board.id)).toEqual(model.map((frame) => frame.caption));
  }, 60_000);

  it("are edited on the copy their editor saw, and hold to their limits", async () => {
    const board = await newBoard();
    const frame = await newFrame(board.id, "a");
    const patch = (body: object) => as("editor", "PATCH", `/storyboards/${board.id}/frames/${frame.id}`, body);
    ok(await patch({ caption: "b", notes: "team", durationMs: 600_000, expectedRowVersion: 0 }));
    expect(statusAnd(await patch({ caption: "c", expectedRowVersion: 0 }))).toEqual([409, "STALE_RESOURCE"]);
    for (const over of [{ caption: "x".repeat(2001) }, { notes: "x".repeat(4001) }, { shotNumber: "x".repeat(21) }, { durationMs: 600_001 }, { position: "a0" }]) {
      expect((await patch({ ...over, expectedRowVersion: 1 })).statusCode, JSON.stringify(over).slice(0, 40)).toBe(400);
    }
    // A frame of another board is no frame of this one.
    const other = await newFrame((await newBoard()).id, "z");
    expect((await as("pm", "PATCH", `/storyboards/${board.id}/frames/${other.id}`, { caption: "q", expectedRowVersion: 0 })).statusCode).toBe(404);
  });

  it("go when nothing names them, and stay as a tombstone once published", async () => {
    const board = await newBoard();
    const [kept, gone] = [await newFrame(board.id, "kept"), await newFrame(board.id, "gone")];
    await published(board.id, [kept.id]);
    for (const frame of [kept, gone]) ok(await as("pm", "DELETE", `/storyboards/${board.id}/frames/${frame.id}?expectedRowVersion=0`));
    const rows = await handle.db.select().from(storyboardFrames).where(eq(storyboardFrames.storyboardId, board.id));
    expect(rows.map((row) => [row.caption, row.deletedAt !== null])).toEqual([["kept", true]]);
    expect(await captions(board.id)).toEqual([]);
  });

  it(`a board holds ${STORYBOARD_FRAME_LIMIT}: the last free slot goes to one of two`, async () => {
    const board = await newBoard();
    await handle.db.insert(storyboardFrames).values(
      Array.from({ length: STORYBOARD_FRAME_LIMIT - 1 }, (_, at) => ({ id: randomUUID(), workspaceId: "a", storyboardId: board.id, position: `a${String(at).padStart(4, "0")}V` })),
    );
    const add = () => as("pm", "POST", `/storyboards/${board.id}/frames`, {});
    // Held shared: only an exclusive lock waits behind it, so both adds do, one after the other.
    const [first, second] = await inOrder({ table: "storyboards", id: board.id, lock: "FOR SHARE" }, add, add);
    expect(first.statusCode, first.body).toBe(201);
    expect(statusAnd(second)).toEqual([409, "FRAME_LIMIT"]);
  });

  it.each(["archive", "frame"] as const)("and archiving meet on the board's lock: the %s comes first", async (winner) => {
    const board = await newBoard();
    const add = () => as("editor", "POST", `/storyboards/${board.id}/frames`, {});
    const archive = () => as("pm", "POST", `/storyboards/${board.id}/archive`, { expectedRowVersion: 0 });
    const held = { table: "storyboards", id: board.id } as const;
    const [added, archived] =
      winner === "frame" ? await inOrder(held, add, archive) : (await inOrder(held, archive, add)).toReversed();
    expect(archived!.statusCode, archived!.body).toBe(200);
    expect(statusAnd(added!)).toEqual(winner === "frame" ? [201, undefined] : [409, "STORYBOARD_ARCHIVED"]);
  });

  it("cost the same to list for one as for many", async () => {
    const [one, many] = [await newBoard(), await newBoard()];
    await newFrame(one.id, "a");
    await handle.db.insert(storyboardFrames).values(
      Array.from({ length: 300 }, (_, at) => ({ id: randomUUID(), workspaceId: "a", storyboardId: many.id, position: `a${String(at).padStart(4, "0")}V` })),
    );
    await analyzeTestDatabase();
    const cost = (id: string) => queriesOf(async () => ok(await as("editor", "GET", `/storyboards/${id}/frames`)));
    const single = await cost(one.id);
    expect(single).toBeGreaterThan(0);
    expect(await cost(many.id)).toBe(single);
  });
});
