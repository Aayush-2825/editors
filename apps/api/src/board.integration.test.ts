/**
 * The board (HUB-PLAN §4, §5.3; MASTER P3-A2): `transition` and `reorder` under
 * the task's lock, one lane at a time, and what each card says of its videos.
 */
import { randomUUID } from "node:crypto";
import { markVersionReady } from "@repo/commands";
import {
  and,
  auditLogs,
  createRepository,
  deliverables,
  eq,
  inArray,
  projects,
  tasks,
  versions,
  waitForLockWaits,
  workflowStatuses,
  workspaces,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import { queriesOf } from "../test/queries.js";
import {
  as,
  category,
  decide,
  ids,
  json,
  open,
  startReviewsHarnessWith,
  stopHarness,
  versionRow,
  world,
  type Who,
} from "../test/reviews-harness.js";

const STATUS = {
  backlog: "status-a",
  inProgress: "status-a-in_progress",
  editing: "board-editing",
  inReview: "status-a-in_review",
  approved: "status-a-approved",
  delivered: "board-delivered",
  archived: "board-archived",
} as const;

beforeAll(async () => {
  await startReviewsHarnessWith(createFakeStorage());
  await handle.db.insert(workflowStatuses).values([
    { id: STATUS.editing, workspaceId: "a", label: "Colour", systemCategory: "in_progress", position: 10 },
    { id: STATUS.delivered, workspaceId: "a", label: "Delivered", systemCategory: "delivered", position: 11 },
    { id: STATUS.archived, workspaceId: "a", label: "Archived", systemCategory: "archived", position: 12 },
  ]);
  await handle.db.insert(projects).values({ id: "board-hidden", workspaceId: "a", name: "Hidden" });
  await analyzeTestDatabase();
}, 90_000);
afterAll(stopHarness);

const row = async (id: string) => (await handle.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const movesOf = async (taskId: string) =>
  (await handle.db.select().from(auditLogs).where(and(eq(auditLogs.targetId, taskId), eq(auditLogs.action, "task.moved")))).length;

/** A new lane of its own, so the order in it is what the test made. */
async function lane(systemCategory: "backlog" | "in_progress" = "in_progress") {
  const id = randomUUID();
  await handle.db.insert(workflowStatuses).values({ id, workspaceId: "a", label: id.slice(0, 8), systemCategory, position: 100 });
  return id;
}

async function card(statusId: string, position = "a0", over: Partial<typeof tasks.$inferInsert> = {}) {
  const id = over.id ?? randomUUID();
  await handle.db.insert(tasks).values({ workspaceId: "a", projectId: "project-a", statusId, position, title: "Card", ...over, id });
  return id;
}

/** The ids of a lane as the board reads it. */
async function order(statusId: string, who: Who = "pm"): Promise<string[]> {
  const response = await as(who, "GET", `/tasks/kanban/columns/${statusId}?limit=100`);
  expect(response.statusCode, response.body).toBe(200);
  return (json(response).tasks as { id: string }[]).map((task) => task.id);
}

const transition = (who: Who, taskId: string, body: object) => as(who, "POST", `/tasks/${taskId}/transition`, body);
const reorder = (who: Who, taskId: string, beforeId: string | null, afterId: string | null) =>
  as(who, "POST", `/tasks/${taskId}/reorder`, { beforeId, afterId });
const status = (response: { statusCode: number; body: string }, expected: number) =>
  expect(response.statusCode, response.body).toBe(expected);

/**
 * Holds `table`'s row, starts `requests` one after another so each is seen to
 * wait in that order, runs `meanwhile` and commits.
 */
async function held<T>(
  table: "tasks" | "deliverables",
  id: string,
  requests: (() => PromiseLike<T>)[],
  meanwhile?: (client: { query: (text: string, values: unknown[]) => Promise<unknown> }) => Promise<unknown>,
): Promise<T[]> {
  const holder = await handle.pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
    const sent: Promise<T>[] = [];
    for (const request of requests) {
      sent.push(Promise.resolve(request()));
      await waitForLockWaits(handle.pool, sent.length);
    }
    await meanwhile?.(holder);
    await holder.query("COMMIT");
    return await Promise.all(sent);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
}

describe("transition", () => {
  it("moves a card between two others, with one version step and one audit row", async () => {
    const from = await lane();
    const to = await lane();
    const [first, second] = [await card(to, "a1"), await card(to, "a2")];
    const moved = await card(from);

    const response = await transition("pm", moved, { toStatusId: to, expectedRowVersion: 0, afterId: first, beforeId: second });
    status(response, 200);
    expect(json(response).task).toMatchObject({ statusId: to, rowVersion: 1 });
    expect(await order(to)).toEqual([first, moved, second]);
    expect(await movesOf(moved)).toBe(1);
  });

  it("puts a card at the end of the lane when no neighbour is named", async () => {
    const to = await lane();
    const there = await card(to, "a1");
    const moved = await card(await lane());
    status(await transition("pm", moved, { toStatusId: to, expectedRowVersion: 0 }), 200);
    expect(await order(to)).toEqual([there, moved]);
  });

  it("refuses a system column, a move the machine has none for, and an old copy", async () => {
    const moved = await card(await lane());
    const system = await transition("pm", moved, { toStatusId: STATUS.inReview, expectedRowVersion: 0 });
    status(system, 409);
    expect(json(system)).toMatchObject({ code: "SYSTEM_TRANSITION", flow: "request_review" });
    const none = await transition("pm", moved, { toStatusId: STATUS.delivered, expectedRowVersion: 0 });
    status(none, 409);
    expect(json(none).code).toBe("INVALID_TRANSITION");
    const stale = await transition("pm", moved, { toStatusId: STATUS.archived, expectedRowVersion: 7 });
    status(stale, 409);
    expect(json(stale)).toMatchObject({ code: "STALE_RESOURCE", current: { rowVersion: 0 } });
  });

  it("refuses a neighbour that is not in the lane it moves to", async () => {
    const to = await lane();
    const elsewhere = await card(await lane(), "a1");
    const moved = await card(await lane());
    const response = await transition("pm", moved, { toStatusId: to, expectedRowVersion: 0, afterId: elsewhere, beforeId: null });
    status(response, 409);
    expect(json(response).code).toBe("NEIGHBOUR_MOVED");
    expect((await row(moved)).rowVersion).toBe(0);
  });

  it("two people move one card: one wins, one is told, one audit row", async () => {
    const moved = await card(await lane());
    const [one, two] = [await lane(), await lane()];
    const answers = await held("tasks", moved, [
      () => transition("pm", moved, { toStatusId: one, expectedRowVersion: 0 }),
      () => transition("owner", moved, { toStatusId: two, expectedRowVersion: 0 }),
    ]);
    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 409]);
    expect(json(answers[1]!)).toMatchObject({ code: "STALE_RESOURCE", current: { rowVersion: 1, statusId: one } });
    expect(await movesOf(moved)).toBe(1);
  });

  it("judges the assignee on the row it locked, not on the one read before", async () => {
    const moved = await card(STATUS.backlog, "a0", { assigneeId: ids.editor });
    // The editor may start their own task; a manager takes it from them meanwhile.
    const [answer] = await held(
      "tasks",
      moved,
      [() => transition("editor", moved, { toStatusId: STATUS.inProgress, expectedRowVersion: 0 })],
      (holder) => holder.query("UPDATE tasks SET assignee_id = $1 WHERE id = $2", [ids.editor2, moved]),
    );
    status(answer!, 409);
    expect(json(answer!).code).toBe("INVALID_TRANSITION");
    expect((await row(moved)).statusId).toBe(STATUS.backlog);
  });
});

describe("move × the system's recompute after a decision", () => {
  async function inReview() {
    const w = await world();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect(await category(w.taskId)).toBe("in_review");
    return { ...w, requestId, rowVersion: (await row(w.taskId)).rowVersion };
  }
  const archive = (w: { taskId: string; rowVersion: number }) => () =>
    transition("pm", w.taskId, { toStatusId: STATUS.archived, expectedRowVersion: w.rowVersion });

  it("the decision first: the move is told what the card is now", async () => {
    const w = await inReview();
    const [decided, moved] = await held("tasks", w.taskId, [() => decide("pm2", w.requestId), archive(w)]);
    status(decided!, 201);
    status(moved!, 409);
    expect(json(moved!)).toMatchObject({ code: "STALE_RESOURCE", current: { statusId: STATUS.approved } });
    expect(await category(w.taskId)).toBe("approved");
  });

  it("the move first: the recompute leaves an archived card where it is", async () => {
    const w = await inReview();
    const [moved, decided] = await held("tasks", w.taskId, [archive(w), () => decide("pm2", w.requestId)]);
    status(moved!, 200);
    status(decided!, 201);
    expect(await category(w.taskId)).toBe("archived");
  });
});

describe("reorder", () => {
  it("leaves the version, the last change and the audit alone", async () => {
    const here = await lane();
    const [first, second, third] = [await card(here, "a1"), await card(here, "a2"), await card(here, "a3")];
    const before = await row(third);
    const response = await reorder("pm", third, second, first);
    status(response, 200);
    expect(await order(here)).toEqual([first, third, second]);
    expect(await row(third)).toMatchObject({ rowVersion: before.rowVersion, updatedAt: before.updatedAt });
    expect(await movesOf(third)).toBe(0);
  });

  it("puts a card at the top or the bottom when one side is empty", async () => {
    const here = await lane();
    const [first, second, third] = [await card(here, "a1"), await card(here, "a2"), await card(here, "a3")];
    status(await reorder("pm", third, first, null), 200);
    expect(await order(here)).toEqual([third, first, second]);
    status(await reorder("pm", third, null, second), 200);
    expect(await order(here)).toEqual([first, second, third]);
  });

  it("is told when a neighbour has left the lane, or the two are the other way round", async () => {
    const here = await lane();
    const [first, second, third] = [await card(here, "a1"), await card(here, "a2"), await card(here, "a3")];
    const gone = await card(await lane(), "a1");
    for (const [beforeId, afterId] of [[gone, null], [first, second], [null, null]] as const) {
      const response = await reorder("pm", third, beforeId, afterId);
      status(response, 409);
      expect(json(response).code).toBe("NEIGHBOUR_MOVED");
    }
  });

  it("is told when both sides name one card", async () => {
    const here = await lane();
    const [first, second] = [await card(here, "a1"), await card(here, "a2")];
    const response = await reorder("pm", second, first, first);
    status(response, 409);
    expect(json(response).code).toBe("NEIGHBOUR_MOVED");
    expect((await row(second)).position).toBe("a2");
  });

  it("names no card the caller cannot see", async () => {
    const here = await lane();
    const hidden = await card(here, "a1", { projectId: "board-hidden" });
    const mine = await card(here, "a2", { assigneeId: ids.editor2 });
    const response = await reorder("editor2", mine, hidden, null);
    status(response, 409);
    expect(json(response).code).toBe("NEIGHBOUR_MOVED");
  });

  it.each([0, 1])("two cards into one gap, order %i: both land between the neighbours", async (turn) => {
    const here = await lane();
    const [first, second] = [await card(here, "a1"), await card(here, "a2")];
    const movers = [await card(here, "a3"), await card(here, "a4")];
    const sent = turn === 0 ? movers : [...movers].reverse();
    const answers = await Promise.all(sent.map((id) => reorder("pm", id, second, first)));
    for (const answer of answers) status(answer, 200);
    const got = await order(here);
    expect([got[0], got[3]]).toEqual([first, second]);
    expect(await order(here)).toEqual(got);
  });

  it("is told when the card left its lane while it waited for the card", async () => {
    const here = await lane();
    const [first, moved] = [await card(here, "a1"), await card(here, "a2")];
    const away = await lane();
    const [answer] = await held(
      "tasks",
      moved,
      [() => reorder("pm", moved, first, null)],
      (holder) => holder.query("UPDATE tasks SET status_id = $1, row_version = row_version + 1 WHERE id = $2", [away, moved]),
    );
    status(answer!, 409);
    expect(json(answer!).code).toBe("NEIGHBOUR_MOVED");
    expect(await row(moved)).toMatchObject({ statusId: away, position: "a2" });
  });

  it("reorders without touching the last change", async () => {
    const here = await lane();
    const [first, second] = [await card(here, "a1"), await card(here, "a2")];
    const before = await row(second);
    status(await reorder("pm", second, first!, null), 200);
    expect((await row(second)).updatedAt).toEqual(before.updatedAt);
  });
});

describe("PATCH under the task's lock", () => {
  it("does not give the task back to whoever it was taken from meanwhile", async () => {
    const task = await card(await lane(), "a0", { assigneeId: ids.editor });
    // The editor sends the task's assignee as they last saw it, which was themself.
    const [answer] = await held(
      "tasks",
      task,
      [() => as("editor", "PATCH", `/tasks/${task}`, { title: "Renamed", assigneeId: ids.editor })],
      (holder) => holder.query("UPDATE tasks SET assignee_id = $1 WHERE id = $2", [ids.editor2, task]),
    );
    status(answer!, 403);
    expect(await row(task)).toMatchObject({ assigneeId: ids.editor2, title: "Card" });
  });
});

describe("a task taken from someone who only had the task", () => {
  const writes: [string, (id: string, statusId: string) => ReturnType<typeof as>][] = [
    ["PATCH", (id) => as("editor2", "PATCH", `/tasks/${id}`, { title: "Renamed" })],
    ["reorder", (id) => reorder("editor2", id, null, null)],
    ["transition", (id) => transition("editor2", id, { toStatusId: STATUS.inProgress, expectedRowVersion: 0 })],
  ];
  it.each(writes)("%s waiting for it changes nothing", async (_name, write) => {
    const here = await lane();
    const task = await card(here, "a1", { assigneeId: ids.editor2, projectId: "board-hidden" });
    const before = await row(task);
    const [answer] = await held(
      "tasks",
      task,
      [() => write(task, here)],
      (holder) => holder.query("UPDATE tasks SET assignee_id = $1 WHERE id = $2", [ids.editor, task]),
    );
    status(answer!, 404);
    expect(await row(task)).toEqual({ ...before, assigneeId: ids.editor });
  });
});

describe("a delete × what else touches a video", () => {
  async function video() {
    const w = await world();
    const version = await versionRow(w.versionId);
    return { ...w, version };
  }
  const remove = (w: { deliverableId: string }) => () => as("pm", "DELETE", `/videos/assets/${w.deliverableId}`);
  const request = (w: { versionId: string; version: { rowVersion: number } }) => () =>
    as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm2 }],
      expectedRowVersion: w.version.rowVersion,
    });
  const videoRow = async (id: string) => (await handle.db.select().from(deliverables).where(eq(deliverables.id, id)))[0]!;

  it("the review request first: the video stays", async () => {
    const w = await video();
    const [asked, removed] = await held("deliverables", w.deliverableId, [request(w), remove(w)]);
    status(asked!, 201);
    status(removed!, 403);
    expect(json(removed!).reason).toBe("state");
    expect((await videoRow(w.deliverableId)).deletedAt).toBeNull();
  });

  it("the delete first: the request finds nothing", async () => {
    const w = await video();
    const [removed, asked] = await held("deliverables", w.deliverableId, [remove(w), request(w)]);
    status(removed!, 200);
    status(asked!, 404);
    expect((await videoRow(w.deliverableId)).deletedAt).not.toBeNull();
  });

  it.each(["delete", "transcode"])("a transcode finishing, the %s first: a deleted version is never current", async (first) => {
    const w = await video();
    const later = randomUUID();
    await handle.db.insert(versions).values({
      id: later,
      workspaceId: "a",
      deliverableId: w.deliverableId,
      versionNumber: 2,
      originalKey: "a/two.mp4",
      uploadedBy: ids.editor,
      processingStatus: "processing",
    });
    const removeLater = () => as("pm", "DELETE", `/videos/versions/${later}`).then((answer) => answer.statusCode);
    const ready = () =>
      markVersionReady(createRepository(handle.db).systemScope("a", "board race"), { versionId: later }).then((result) => result);
    const results = await held<number | string>("deliverables", w.deliverableId, first === "delete" ? [removeLater, ready] : [ready, removeLater]);
    const after = await videoRow(w.deliverableId);
    const [second] = await handle.db.select().from(versions).where(eq(versions.id, later));
    if (first === "delete") {
      expect(results).toEqual([200, "skipped"]);
      expect(second!.deletedAt).not.toBeNull();
      expect(after.currentVersionId).toBe(w.versionId);
    } else {
      // Ready and current first: deleting the current version is judged on that.
      expect(results).toEqual(["ready", 200]);
      expect(second!.deletedAt === null ? second!.id : w.versionId).toBe(after.currentVersionId);
    }
  });
});

describe("one lane at a time", () => {
  it("pages through every card once, by position then id, and matches the board", async () => {
    const here = await lane();
    const made: { id: string; position: string }[] = [];
    for (const position of ["a2", "a0", "a1", "a0", "a0"]) made.push({ id: await card(here, position), position });
    const wanted = made.sort((a, b) => (a.position === b.position ? (a.id < b.id ? -1 : 1) : a.position < b.position ? -1 : 1)).map((c) => c.id);

    const board = json(await as("pm", "GET", "/tasks/kanban?limitPerColumn=2")).columns[here];
    expect(board).toMatchObject({ totalCount: 5, hasMore: true });
    const seen = (board.tasks as { id: string }[]).map((task) => task.id);
    let cursor = board.nextCursor as string | null;
    while (cursor) {
      const page = json(await as("pm", "GET", `/tasks/kanban/columns/${here}?limit=2&cursor=${cursor}`));
      expect(page.totalCount).toBe(5);
      seen.push(...(page.tasks as { id: string }[]).map((task) => task.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(wanted);
  });

  it("orders cards of one place by id in byte order, as its cursor compares them", async () => {
    const here = await lane();
    const tag = randomUUID();
    const [lower, upper] = [await card(here, "a1", { id: `${tag}-a` }), await card(here, "a1", { id: `${tag}-B` })];
    expect(await order(here)).toEqual([upper, lower]);
    const first = json(await as("pm", "GET", `/tasks/kanban/columns/${here}?limit=1`));
    const next = json(await as("pm", "GET", `/tasks/kanban/columns/${here}?limit=1&cursor=${first.nextCursor}`));
    expect([...first.tasks, ...next.tasks].map((task: { id: string }) => task.id)).toEqual([upper, lower]);
  });

  it("refuses a cursor of other filters, and a lane that is not there", async () => {
    const here = await lane();
    await card(here, "a1");
    await card(here, "a2");
    const page = json(await as("pm", "GET", `/tasks/kanban/columns/${here}?limit=1`));
    const other = await as("pm", "GET", `/tasks/kanban/columns/${here}?limit=1&priority=high&cursor=${page.nextCursor}`);
    status(other, 400);
    expect(json(other).code).toBe("INVALID_CURSOR");
    status(await as("pm", "GET", "/tasks/kanban/columns/nowhere"), 404);
    status(await as("client", "GET", `/tasks/kanban/columns/${here}`), 403);
  });

  it("holds only what the caller sees", async () => {
    const here = await lane();
    await card(here, "a1", { projectId: "board-hidden" });
    const mine = await card(here, "a2", { assigneeId: ids.editor2 });
    expect(await order(here, "editor2")).toEqual([mine]);
    expect(json(await as("editor2", "GET", `/tasks/kanban/columns/${here}`)).totalCount).toBe(1);
  });

  it("says of each card which videos it has, and the newest version", async () => {
    const here = await lane();
    const w = await world();
    await handle.db.update(tasks).set({ statusId: here }).where(eq(tasks.id, w.taskId));
    const bare = await card(here, "a1");
    const page = json(await as("pm", "GET", `/tasks/kanban/columns/${here}`));
    const by = new Map((page.tasks as { id: string; deliverables: unknown }[]).map((task) => [task.id, task.deliverables]));
    expect(by.get(w.taskId)).toEqual({
      count: 1,
      latest: { versionNumber: 1, posterUrl: null, reviewStatus: "draft", isClientVisible: true },
    });
    expect(by.get(bare)).toEqual({ count: 0, latest: null });

    await handle.db.update(deliverables).set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) }).where(eq(deliverables.id, w.deliverableId));
    const after = json(await as("pm", "GET", `/tasks/kanban/columns/${here}`));
    expect((after.tasks as { id: string; deliverables: unknown }[]).find((task) => task.id === w.taskId)!.deliverables).toEqual({ count: 0, latest: null });
  });

  it("takes as many queries for fifty cards as for one", async () => {
    const one = await lane();
    const many = await lane();
    await card(one, "a1");
    for (let n = 0; n < 50; n++) await card(many, "a1");
    const counted = (statusId: string) => queriesOf(() => as("pm", "GET", `/tasks/kanban/columns/${statusId}?limit=100`));
    const single = await counted(one);
    expect(single).toBeGreaterThan(0);
    expect(await counted(many)).toBe(single);
  });

  it("shows nothing of a deleted project", async () => {
    const here = await lane();
    const projectId = randomUUID();
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: "Gone" });
    const task = await card(here, "a1", { projectId });
    expect(await order(here)).toEqual([task]);
    await handle.db.update(projects).set({ deletedAt: new Date(), purgeAfter: new Date(Date.now() + 86_400_000) }).where(eq(projects.id, projectId));
    expect(await order(here)).toEqual([]);
    status(await transition("pm", task, { toStatusId: STATUS.backlog, expectedRowVersion: 0 }), 404);
    status(await reorder("pm", task, null, null), 404);
  });
});

describe("a read-only workspace", () => {
  it("reads its lanes and moves nothing", async () => {
    const here = await lane();
    const task = await card(here, "a1");
    await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
    try {
      expect(await order(here)).toEqual([task]);
      for (const response of [
        await transition("pm", task, { toStatusId: STATUS.archived, expectedRowVersion: 0 }),
        await reorder("pm", task, null, null),
      ]) {
        status(response, 403);
        expect(json(response).reason).toBe("read_only");
      }
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(inArray(workspaces.id, ["a"]));
    }
  });
});

describe("the legacy move route", () => {
  it("is gone: /transition and /reorder are the only drops", async () => {
    const here = await lane();
    const task = await card(here, "a1");
    status(await as("pm", "POST", `/tasks/${task}/move`, { statusId: here, expectedRowVersion: 0 }), 404);
  });
});
