/** Drawings on a project's board (OV-API-SPEC §3 and §5): the routes, their limits and their locks. */
import { randomUUID } from "node:crypto";
import { and, asc, auditLogs, canvases, canvasShapes, clients, comments, eq, isNotNull, outboxEvents, projects, waitForLockWaits } from "@repo/db/testing";
import { CANVAS_SHAPE_LIMIT, CANVAS_SHAPE_ROW_LIMIT, CANVAS_SHAPE_Z_MAX } from "@repo/shared";
import { createRepository } from "@repo/db";
import { purgeWorkspace } from "@repo/commands";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, json, startReviewsHarness, stopHarness, world, type Who } from "../test/reviews-harness.js";

beforeAll(() => startReviewsHarness(), 60_000);
afterAll(stopHarness);

const PROJECT = "project-a";
const at = "/projects/project-a/canvas";
const ORDERS = [true, false] as const;
type Answer = { statusCode: number; json: () => unknown; body: string };
const ok = (answer: Answer, status = 200) => {
  expect(answer.statusCode, answer.body).toBe(status);
  return json(answer as never);
};
const outcome = (answer: Answer) => [answer.statusCode, (answer.json() as { code?: string }).code];

const line = (over: object = {}) => ({ kind: "line", color: "ink", width: "thin", from: [0, 0], to: [10, 10], ...over });
type Shape = { id: string; rowVersion: number; z: number; geometry: Record<string, unknown>; color: string };
const add = (shapes: object[] = [line()], who: Who = "pm") => as(who, "POST", `${at}/shapes`, { shapes });
const added = async (shapes: object[] = [line()], who: Who = "pm") => ok(await add(shapes, who), 201).shapes as Shape[];
const list = async (query = "", who: Who = "pm") => ok(await as(who, "GET", `${at}/shapes${query}`)) as { shapes: Shape[]; nextCursor: string | null };
const patch = (shapes: object[], who: Who = "editor") => as(who, "PATCH", `${at}/shapes`, { shapes });
const remove = (shapes: object[], who: Who = "editor") => as(who, "DELETE", `${at}/shapes`, { shapes });
const restore = (shapes: object[], who: Who = "editor") => as(who, "POST", `${at}/shapes/restore`, { shapes });
/** Workspace `b` has a drawing of its own from the fixtures. */
const stored = () => handle.db.select().from(canvasShapes).where(eq(canvasShapes.workspaceId, "a"));
const ref = (shape: Shape, expectedRowVersion = shape.rowVersion) => ({ id: shape.id, expectedRowVersion });

const board = async () => (await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT)))[0]!;
const clear = async () => {
  await handle.db.delete(comments).where(eq(comments.workspaceId, "a"));
  await handle.db.delete(canvases).where(eq(canvases.projectId, PROJECT));
};
/** A board holding `count` drawings, `deleted` of them removed. */
async function filled(count: number, deleted = 0) {
  await clear();
  const [first] = await added();
  const [row] = await handle.db.select().from(canvasShapes).where(eq(canvasShapes.id, first!.id));
  for (let from = 1; from < count; from += 1000) {
    await handle.db.insert(canvasShapes).values(
      Array.from({ length: Math.min(1000, count - from) }, (_, n) => ({ ...row!, id: randomUUID(), deletedAt: from + n <= deleted ? new Date() : null })),
    );
  }
}

describe("drawings on a board", () => {
  it("are added, listed in pages and stacked above one another, apart from the board's answer", async () => {
    await clear();
    expect(await list()).toEqual({ shapes: [], nextCursor: null });
    const before = (await as("pm", "GET", at)).body;
    const made = await added([line(), { kind: "text", color: "info", width: "regular", x: 1, y: 2, text: "Cut here" }], "editor");
    expect(made.map((shape) => shape.z)).toEqual([0, 1]);
    expect(made[1]).toEqual({ id: made[1]!.id, kind: "text", color: "info", width: "regular", geometry: { x: 1, y: 2, text: "Cut here" }, z: 1, rowVersion: 0 });
    const first = await list("?limit=1");
    const second = await list(`?limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
    // One request's drawings share their instant, so the pages hold them in the order of their ids.
    expect([...first.shapes, ...second.shapes].map((shape) => shape.id)).toEqual(made.map((shape) => shape.id).sort());
    expect(second.nextCursor).toBeNull();
    const after = JSON.parse((await as("pm", "GET", at)).body);
    expect({ ...after, canvas: null }).toEqual({ ...JSON.parse(before), canvas: null });
  });

  it("are listed in as many queries for fifty as for one", async () => {
    await clear();
    await added();
    const one = await queriesOf(() => list());
    await added(Array.from({ length: 49 }, () => line()));
    expect(one).toBeGreaterThan(0);
    expect(await queriesOf(() => list())).toBe(one);
  });

  it("answer the same for the same id and body, and refuse the id for anything else", async () => {
    await clear();
    const id = randomUUID();
    const first = await added([line({ id })]);
    // The same, also with its id written in capitals and its points before rounding.
    expect(await added([line({ id: id.toUpperCase(), from: [0.001, 0] })])).toEqual(first);
    expect(await stored()).toHaveLength(1);
    expect(outcome(await add([line({ id, color: "urgent" })]))).toEqual([409, "CANVAS_SHAPE_EXISTS"]);
    ok(await remove([ref(first[0]!)]));
    expect(outcome(await add([line({ id })]))).toEqual([409, "CANVAS_SHAPE_EXISTS"]);
  });

  it("refuse an unknown key, a colour that is no token and 2,001 points, and store nothing", async () => {
    await clear();
    const points = Array.from({ length: 2001 }, () => [0, 0]);
    for (const shape of [line({ link: "x" }), line({ color: "#000" }), line({ to: [1_000_001, 0] }), { kind: "stroke", color: "ink", width: "thin", points }]) {
      expect(outcome(await add([shape]))).toEqual([400, "VALIDATION_ERROR"]);
    }
    const [shape] = await added();
    for (const geometry of [{ link: "x" }, { from: [0, 0], to: [1, 1], color: "urgent" }, { from: [0, 0] }]) {
      expect(outcome(await patch([{ ...ref(shape!), geometry }])), JSON.stringify(geometry)).toEqual([422, "CANVAS_SHAPE_INVALID"]);
    }
    expect((await list()).shapes).toEqual([shape]);
  });

  it("refuse half a character, and a place so high that the next drawing would have none", async () => {
    await clear();
    const text = { kind: "text", color: "ink", width: "thin", x: 0, y: 0, text: "a\ud800" };
    expect(outcome(await add([text]))).toEqual([400, "VALIDATION_ERROR"]);
    const [shape] = await added([{ ...text, text: "a \u{1F3AC}" }]);
    expect(outcome(await patch([{ ...ref(shape!), geometry: { x: 0, y: 0, text: "\udc00" } }]))).toEqual([422, "CANVAS_SHAPE_INVALID"]);
    expect(outcome(await patch([{ ...ref(shape!), z: 2_147_483_647 }]))).toEqual([400, "VALIDATION_ERROR"]);
    ok(await patch([{ ...ref(shape!), z: CANVAS_SHAPE_Z_MAX }]));
    expect((await added())[0]!.z).toBe(CANVAS_SHAPE_Z_MAX + 1);
  });

  it("are changed each by its row version", async () => {
    await clear();
    const [a, b] = await added([line(), line()]);
    const gone = randomUUID();
    const first = ok(await patch([{ ...ref(a!), geometry: { from: [1, 1], to: [2, 2] }, color: "success", z: 9 }, { id: b!.id, expectedRowVersion: 4, color: "urgent" }, { id: gone, expectedRowVersion: 0, z: 1 }]));
    expect(first.shapes).toMatchObject([
      { id: a!.id, status: "ok", shape: { rowVersion: 1, color: "success", z: 9, geometry: { from: [1, 1], to: [2, 2] } } },
      { id: b!.id, status: "stale", shape: { rowVersion: 0, color: "ink" } },
      { id: gone, status: "gone" },
    ]);
    expect(await queriesOf(() => patch([{ id: a!.id, expectedRowVersion: 9, z: 1 }]))).toBe(await queriesOf(() => patch([ref(a!, 9), ref(b!, 9)].map((one) => ({ ...one, z: 1 })))));
  });

  it("are removed with one audit row, and brought back", async () => {
    await clear();
    const [a, b] = await added([line(), line()]);
    const removed = ok(await remove([ref(a!), ref(b!, 3)]));
    expect(removed.shapes.map((one: { status: string }) => one.status)).toEqual(["ok", "stale"]);
    expect((await list()).shapes.map((shape) => shape.id)).toEqual([b!.id]);
    const logged = await handle.db.select().from(auditLogs).where(eq(auditLogs.action, "canvas.shapes_deleted")).orderBy(asc(auditLogs.createdAt));
    expect(logged.at(-1)!.metadata).toEqual({ count: 1 });
    // Gone to a change, and a second removal is gone too.
    expect(ok(await patch([{ ...ref(a!, 1), z: 3 }])).shapes[0]!.status).toBe("gone");
    expect(ok(await remove([ref(a!, 1)])).shapes[0]!.status).toBe("gone");
    expect(ok(await restore([ref(a!, 0)])).shapes[0]!.status).toBe("stale");
    expect(ok(await restore([ref(a!, 1)])).shapes[0]).toMatchObject({ status: "ok", shape: { rowVersion: 2 } });
    expect((await list()).shapes).toHaveLength(2);
  });

  it("write one outbox event for a change, and none for a change that changed nothing", async () => {
    await clear();
    const count = async () => (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "canvas.changed"))).length;
    const start = await count();
    const [a] = await added([line({ id: randomUUID() })]);
    expect(await count()).toBe(start + 1);
    ok(await patch([{ id: a!.id, expectedRowVersion: 5, z: 1 }]));
    ok(await restore([ref(a!)]));
    expect(await count()).toBe(start + 1);
  });

  it("answers 404 to staff who only hold a task there, 403 to a client, and writes nothing", async () => {
    await clear();
    const [a] = await added();
    const calls = [
      ["GET", `${at}/shapes`],
      ["POST", `${at}/shapes`, { shapes: [line()] }],
      ["PATCH", `${at}/shapes`, { shapes: [{ ...ref(a!), z: 4 }] }],
      ["DELETE", `${at}/shapes`, { shapes: [ref(a!)] }],
      ["POST", `${at}/shapes/restore`, { shapes: [ref(a!)] }],
    ] as const;
    for (const [method, url, body] of calls) {
      expect((await as("writer", method, url, body)).statusCode, `writer ${method} ${url}`).toBe(404);
      expect((await as("client", method, url, body)).statusCode, `client ${method} ${url}`).toBe(403);
    }
    expect((await list()).shapes).toEqual([a]);
  });

  it("are found through their own project alone", async () => {
    await clear();
    const [a] = await added([line()]);
    await handle.db.insert(projects).values({ id: "project-other", workspaceId: "a", name: "Other" }).onConflictDoNothing();
    const elsewhere = "/projects/project-other/canvas/shapes";
    await added([line()]);
    ok(await as("pm", "POST", elsewhere, { shapes: [line()] }), 201);
    for (const [method, url] of [["PATCH", elsewhere], ["DELETE", elsewhere], ["POST", `${elsewhere}/restore`]] as const) {
      const shape = method === "PATCH" ? { ...ref(a!), z: 3 } : ref(a!);
      expect(ok(await as("pm", method, url, { shapes: [shape] })).shapes).toEqual([{ id: a!.id, status: "gone" }]);
    }
    expect(ok(await as("pm", "GET", elsewhere)).shapes.map((shape: Shape) => shape.id)).not.toContain(a!.id);
  });
});

describe("limits", () => {
  it(`holds ${CANVAS_SHAPE_LIMIT} live drawings, however two adds arrive`, async () => {
    await filled(CANVAS_SHAPE_LIMIT - 1);
    for (const firstLeads of ORDERS) {
      const one = () => add([line()]);
      const two = () => add([line()], "editor");
      const results = await inOrder({ table: "canvases", id: (await board()).id }, firstLeads ? one : two, firstLeads ? two : one);
      expect(results.map((answer) => answer.statusCode)).toEqual([201, 409]);
      expect(outcome(results[1])).toEqual([409, "CANVAS_LIMIT"]);
      await handle.db.delete(canvasShapes).where(eq(canvasShapes.id, (json(results[0]).shapes[0] as Shape).id));
    }
  }, 120_000);

  it("holds them against two restores, and a restore against an add", async () => {
    await filled(CANVAS_SHAPE_LIMIT + 1, 2);
    const gone = await handle.db.select().from(canvasShapes).where(and(eq(canvasShapes.canvasId, (await board()).id), isNotNull(canvasShapes.deletedAt)));
    const back = (at: number) => () => restore([{ id: gone[at]!.id, expectedRowVersion: gone[at]!.rowVersion }]);
    const again = async (first: () => PromiseLike<Answer>, second: () => PromiseLike<Answer>) => {
      const results = await inOrder({ table: "canvases", id: (await board()).id }, first, second);
      expect(outcome(results[1]), results[1].body).toEqual([409, "CANVAS_LIMIT"]);
      expect(results[0].statusCode, results[0].body).toBeLessThan(300);
      return results[0];
    };
    await again(back(0), back(1));
    // Room for one once more: the first is removed again.
    ok(await remove([{ id: gone[0]!.id, expectedRowVersion: gone[0]!.rowVersion + 1 }]));
    gone[0]!.rowVersion += 2;
    const adding = () => add([line()]);
    const added = json((await again(adding, back(0))) as never).shapes[0] as Shape;
    ok(await remove([ref(added)]));
    await again(back(0), adding);
  }, 120_000);

  it("counts removed drawings against the rows, and a restore against the live ones", async () => {
    await filled(CANVAS_SHAPE_ROW_LIMIT, CANVAS_SHAPE_ROW_LIMIT - 1);
    expect(outcome(await add())).toEqual([409, "CANVAS_LIMIT"]);
    const mine = eq(canvasShapes.canvasId, (await board()).id);
    await handle.db.update(canvasShapes).set({ deletedAt: null }).where(mine);
    const [row] = await handle.db.select().from(canvasShapes).where(mine).limit(1);
    await handle.db.update(canvasShapes).set({ deletedAt: new Date() }).where(eq(canvasShapes.id, row!.id));
    expect(outcome(await restore([{ id: row!.id, expectedRowVersion: row!.rowVersion }]))).toEqual([409, "CANVAS_LIMIT"]);
  }, 120_000);
});

describe("locks", () => {
  it("takes a change and a removal of one drawing in either order", async () => {
    for (const changeLeads of ORDERS) {
      await clear();
      const [a] = await added();
      const change = () => patch([{ ...ref(a!), z: 5 }]);
      const removal = () => remove([ref(a!)]);
      const results = await inOrder({ table: "canvas_shapes", id: a!.id }, changeLeads ? change : removal, changeLeads ? removal : change);
      expect(results.map((answer) => ok(answer).shapes[0]!.status)).toEqual(changeLeads ? ["ok", "stale"] : ["ok", "gone"]);
    }
  });

  it("never deadlocks a restore against a change or a removal of the same drawing", async () => {
    for (const other of [patch, remove]) {
      for (const restoreLeads of ORDERS) {
        await clear();
        const [a] = await added();
        ok(await remove([ref(a!)]));
        const back = () => restore([ref(a!, 1)]);
        // The version a restore leaves: after it the drawing is there to touch, before it gone.
        const touch = () => other([{ ...ref(a!, 2), ...(other === patch ? { z: 5 } : {}) }]);
        const results = await inOrder({ table: "canvases", id: (await board()).id }, restoreLeads ? back : touch, restoreLeads ? touch : back);
        expect(results.map((answer) => ok(answer).shapes[0]!.status)).toEqual(restoreLeads ? ["ok", "ok"] : ["gone", "ok"]);
      }
    }
  });

  it("makes an add wait for cards being removed", async () => {
    await clear();
    const card = ok(await as("pm", "POST", `${at}/items`, { items: [{ kind: "note", noteText: "n", x: 0, y: 0, width: 100, height: 100 }] }), 201).items[0] as { id: string };
    // Only the card is held: the removal waits on it with the board in hand, and the add waits on the removal.
    const results = await inOrder({ table: "canvas_items", id: card.id }, () => as("editor", "DELETE", `${at}/items`, { ids: [card.id] }), () => add());
    expect(results.map((answer) => answer.statusCode)).toEqual([200, 201]);
  });

  it("lets a change of a drawing and a removal of a card pass one another, which share no row", async () => {
    await clear();
    const [a] = await added();
    const card = ok(await as("pm", "POST", `${at}/items`, { items: [{ kind: "note", noteText: "n", x: 0, y: 0, width: 100, height: 100 }] }), 201).items[0] as { id: string };
    for (const [table, held, waiting, free] of [
      ["canvas_items", card.id, () => as("editor", "DELETE", `${at}/items`, { ids: [card.id] }), () => patch([{ ...ref(a!), z: 2 }])],
      ["canvas_shapes", a!.id, () => patch([{ ...ref(a!, 1), z: 3 }]), () => as("editor", "DELETE", `${at}/items`, { ids: [randomUUID(), card.id] })],
    ] as const) {
      const client = await handle.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [held]);
        const blocked = Promise.resolve(waiting());
        await waitForLockWaits(handle.pool, 1);
        ok(await free());
        await client.query("COMMIT");
        ok(await blocked);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
  });

  it("takes a drawing and a publication of the board one after the other", async () => {
    const { deliverableId } = await world();
    for (const drawingLeads of ORDERS) {
      await clear();
      ok(await as("pm", "POST", `${at}/items`, { items: [{ kind: "deliverable", ref: { id: deliverableId }, x: 0, y: 0, width: 320, height: 180 }] }), 201);
      const [a] = await added();
      const drawing = () => patch([{ ...ref(a!), z: 7 }]);
      const publication = () => as("pm", "POST", `${at}/publications`, {});
      const results = await inOrder({ table: "canvases", id: (await board()).id }, drawingLeads ? drawing : publication, drawingLeads ? publication : drawing);
      expect(results.map((answer) => answer.statusCode)).toEqual(drawingLeads ? [200, 201] : [201, 200]);
    }
  });

  it("takes a drawing and a move of the project to another company one after the other", async () => {
    await handle.db.insert(clients).values({ id: "client-a2", workspaceId: "a", name: "Second company" }).onConflictDoNothing();
    for (const drawingLeads of ORDERS) {
      await clear();
      await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, PROJECT));
      const [a] = await added();
      const drawing = () => patch([{ ...ref(a!), z: 7 }]);
      const move = () => as("owner", "PATCH", `/projects/${PROJECT}`, { clientId: "client-a2" });
      // With the drawing first only its own row is held, so that the move is seen to wait on the change.
      const held = drawingLeads ? ({ table: "canvas_shapes", id: a!.id } as const) : ({ table: "projects", id: PROJECT } as const);
      const results = await inOrder(held, drawingLeads ? drawing : move, drawingLeads ? move : drawing);
      expect(results.map((answer) => answer.statusCode), results.map((answer) => answer.body).join()).toEqual([200, 200]);
    }
    await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, PROJECT));
  });
});

describe("the purge", () => {
  it("removes for good what was removed more than 30 days ago, and nothing else", async () => {
    await clear();
    const [old, recent, live] = await added([line(), line(), line()]);
    ok(await remove([ref(old!), ref(recent!)]));
    await handle.db.update(canvasShapes).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(canvasShapes.id, old!.id));
    await purgeWorkspace(createRepository(handle.db).systemScope("a", "purge test"), async () => undefined);
    const rows = await handle.db.select().from(canvasShapes).where(eq(canvasShapes.canvasId, (await board()).id));
    expect(rows.map((row) => row.id).sort()).toEqual([recent!.id, live!.id].sort());
  });
});
