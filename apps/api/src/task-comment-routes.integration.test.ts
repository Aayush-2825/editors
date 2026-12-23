/** `GET` and `POST /tasks/:taskId/comments` (P2-A): the team's notes on a task. */
import { comments, eq, generateId, outboxEvents, projectMemberAssignments } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 90_000);
afterAll(stopHarness);

const say = (who: Who, taskId: string, over: object = {}) => as(who, "POST", `/tasks/${taskId}/comments`, { body: "Use the wide take", ...over });
const list = (who: Who, taskId: string, query = "") => as(who, "GET", `/tasks/${taskId}/comments${query}`);
const outcome = (response: { statusCode: number; json: () => unknown }) =>
  response.statusCode < 300 ? response.statusCode : `${response.statusCode} ${json(response).code}`;

describe("comments on a task, over HTTP", () => {
  it("are written and listed, oldest first, with who wrote them and what the reader may do", async () => {
    const { taskId } = await world();
    const first = await say("editor", taskId);
    expect(first.statusCode, first.body).toBe(201);
    const { id } = json(first).comment;
    expect(json(first).comment).toMatchObject({ plainText: "Use the wide take", audience: "internal", versionId: null, frame: null, author: { name: "editor" } });
    expect((await say("pm", taskId, { body: "Agreed", parentId: id })).statusCode).toBe(201);
    const page = json(await list("pm", taskId));
    expect(page.nextCursor).toBeNull();
    expect(page.comments.map((c: Record<string, unknown>) => [c.plainText, c.parentId])).toEqual([["Use the wide take", null], ["Agreed", id]]);
    expect(page.comments[0]._perm.actions).toContain("resolve");
    expect(JSON.stringify(page)).not.toMatch(/@starship|Email/);
  });

  it("page through, and leave out what was deleted", async () => {
    const { taskId } = await world();
    for (const body of ["1", "2", "3", "4"]) await say("pm", taskId, { body });
    await handle.db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.plainText, "2"));
    const one = json(await list("editor", taskId, "?limit=2"));
    const two = json(await list("editor", taskId, `?limit=2&cursor=${one.nextCursor}`));
    expect([...one.comments, ...two.comments].map((c: { plainText: string }) => c.plainText)).toEqual(["1", "3", "4"]);
    expect(two.nextCursor).toBeNull();
    const other = await world();
    expect((await list("editor", other.taskId, `?cursor=${one.nextCursor}`)).statusCode).toBe(400);
  });

  it("are for staff who see the task: anyone else is told there is none", async () => {
    const { taskId } = await world();
    const seen = async (who: Who) => [outcome(await list(who, taskId)), outcome(await say(who, taskId))];
    expect(await seen("owner")).toEqual([200, 201]);
    expect(await seen("pm")).toEqual([200, 201]);
    expect(await seen("editor")).toEqual([200, 201]);
    // Off the project, but the task is theirs.
    const place = await handle.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, "m-editor")).returning();
    expect(await seen("editor")).toEqual([200, 201]);
    await handle.db.insert(projectMemberAssignments).values(place);
    for (const who of ["editor2", "writer", "client", "client2"] as const) expect(await seen(who), who).toEqual(["404 NOT_FOUND", "404 NOT_FOUND"]);
    expect(outcome(await say("pm", generateId()))).toBe("404 NOT_FOUND");
    expect(outcome(await say("pm", "task-b"))).toBe("404 NOT_FOUND");
  });

  it("take neither an audience nor a frame, and no empty words", async () => {
    const { taskId } = await world();
    for (const over of [{ visibility: "client" }, { audience: "client" }, { frame: 3 }, { body: "  " }, { body: "x".repeat(4001) }]) {
      expect(outcome(await say("pm", taskId, over)), JSON.stringify(over)).toBe("400 VALIDATION_ERROR");
    }
    expect(json(await list("pm", taskId)).comments).toEqual([]);
  });

  it("notify nobody yet", async () => {
    const { taskId } = await world();
    const { id } = json(await say("pm", taskId)).comment;
    expect(await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, id))).toEqual([]);
  });

  it("race the deletion of the task, both orders: 404 or gone with it, never a 500", async () => {
    for (const commentFirst of [true, false]) {
      const { taskId } = await world();
      const [write, remove] = [() => say("pm", taskId), () => as("pm", "DELETE", `/tasks/${taskId}`)];
      const held = { table: "tasks", id: taskId } as const;
      const [a, b] = await (commentFirst ? inOrder(held, write, remove) : inOrder(held, remove, write));
      expect([outcome(a), outcome(b)]).toEqual(commentFirst ? [201, 200] : [200, "404 TASK_NOT_FOUND"]);
      expect(await handle.db.select().from(comments).where(eq(comments.taskId, taskId))).toEqual([]);
    }
  });

  it("take the same queries for 1 and for 50", async () => {
    const { taskId } = await world();
    await say("pm", taskId);
    await analyzeTestDatabase();
    const one = await queriesOf(() => list("pm", taskId));
    const [row] = await handle.db.select().from(comments).where(eq(comments.taskId, taskId));
    await handle.db.insert(comments).values(Array.from({ length: 49 }, () => ({ ...row!, id: generateId() })));
    await analyzeTestDatabase();
    expect(json(await list("pm", taskId)).comments).toHaveLength(50);
    expect(one).toBeGreaterThan(0);
    expect(await queriesOf(() => list("pm", taskId))).toBe(one);
  });
});
