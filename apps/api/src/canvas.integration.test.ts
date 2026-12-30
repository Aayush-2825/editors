/** The canvas of a project, what is published of it, and what outsiders are shown (CANVAS-MODE-PLAN §5–§10, §13). */
import { randomUUID } from "node:crypto";
import {
  asc,
  auditLogs,
  canvasEdges,
  canvasItems,
  canvasPublicationEdges,
  canvasPublicationItems,
  canvases,
  comments,
  deliverables,
  eq,
  notifications,
  outboxEvents,
  scripts,
  scriptVersions,
  storyboardFrames,
  storyboardImages,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  shareLinks,
  versions,
  clientProjectAccess,
  waitForLockWaits,
} from "@repo/db/testing";
import { CANVAS_ITEM_LIMIT } from "@repo/shared";
import type { StorageClient } from "@repo/storage";
import { consumeEmail, consumeInbox, type OutgoingEmail } from "@repo/events/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumerEventOf } from "../test/consume.js";
import { app, handle, ownerPool } from "../test/fixtures.js";
import { Browser } from "../test/guest-browser.js";
import { inOrder } from "../test/in-order.js";
import { queriesOf } from "../test/queries.js";
import { as, decide, decisionsOf, HEADERS, ids, json, open, startReviewsHarnessWith, stopHarness, world, type Who } from "../test/reviews-harness.js";

const storage = { presignGetObject: (key: string) => Promise.resolve(`https://signed.test/${key}`) } as unknown as StorageClient;
beforeAll(() => startReviewsHarnessWith(storage), 60_000);
afterAll(stopHarness);

const ORDERS = [true, false] as const;
type Answer = { statusCode: number; json: () => unknown; body: string };
const ok = (answer: Answer, status = 200) => {
  expect(answer.statusCode, answer.body).toBe(status);
  return json(answer as never);
};
const outcome = (answer: Answer) => [answer.statusCode, (answer.json() as { code?: string }).code];

const PROJECT = "project-a";
const at = "/projects/project-a";
const box = { x: 0, y: 0, width: 320, height: 180 };
type Card = { kind: string; ref?: { id: string; versionId?: string; blockId?: string }; noteText?: string; x?: number; y?: number };
const add = (items: Card[], who: Who = "pm", key?: string) =>
  as(who, "POST", `${at}/canvas/items`, { items: items.map((item) => ({ ...box, ...item })) }, key ?? randomUUID());
const added = async (items: Card[], who: Who = "pm") => ok(await add(items, who), 201).items as { id: string; rowVersion: number }[];
const note = (noteText = "team secret", x = 0): Card => ({ kind: "note", noteText, x });
const read = async (who: Who = "pm") => ok(await as(who, "GET", `${at}/canvas`));
/** A canvas goes with its project alone, so a test that wants a bare one removes what hangs on it first. */
const clear = async () => {
  await handle.db.delete(comments).where(eq(comments.workspaceId, "a"));
  await handle.db.delete(canvases).where(eq(canvases.projectId, PROJECT));
};
const arrow = async (fromItemId: string, toItemId: string, label = "because") =>
  ok(await as("pm", "POST", `${at}/canvas/edges`, { fromItemId, toItemId, label }), 201).edge as { id: string; rowVersion: number };

/** A video of the project the client can see, and one they cannot. */
async function videos() {
  const shown = await world();
  const hidden = await world();
  await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, hidden.versionId));
  return { shown, hidden };
}
/** A published script version with one block for the client. */
async function script() {
  const scriptId = randomUUID();
  const versionId = randomUUID();
  await handle.db.insert(scripts).values({ id: scriptId, workspaceId: "a", projectId: PROJECT, title: "Script", createdByUserId: ids.writer });
  await handle.db.insert(scriptVersions).values({
    id: versionId,
    workspaceId: "a",
    scriptId,
    versionNumber: 1,
    title: "Script",
    content: [{ id: "block-1", type: "paragraph", props: {}, children: [], content: [{ type: "text", text: "Hello there", styles: {} }] }],
    createdByUserId: ids.pm,
    label: "v1",
    reason: "manual",
    reviewStatus: "draft",
    isClientVisible: true,
  });
  return { scriptId, versionId };
}
const videoCard = (w: { deliverableId: string }, x = 0): Card => ({ kind: "deliverable", ref: { id: w.deliverableId }, x });
const publish = (who: Who = "pm") => as(who, "POST", `${at}/canvas/publications`, {});
const published = async () => ok(await publish(), 201).publication as { id: string; number: number };
const portal = () => as("client", "GET", `/portal${at}/canvas`);
/** How a client names a card: its place among those they are shown, and the token they were shown with it. */
const onCard = async (ordinal: number) => ({ ordinal, cardToken: ok(await portal()).items[ordinal].cardToken as string });

describe("the live board", () => {
  it("is empty until the first card, and a read writes nothing", async () => {
    await clear();
    const empty = await read();
    expect(empty).toMatchObject({ canvas: null, items: [], edges: [] });
    expect(empty._perm.actions).toContain("update");
    expect(await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT))).toEqual([]);
  });

  it("holds ids and nothing of what they point at, once for one key", async () => {
    await clear();
    const { shown } = await videos();
    const key = randomUUID();
    const cards: Card[] = [videoCard(shown), { kind: "task", ref: { id: shown.taskId } }, note()];
    const first = ok(await add(cards, "editor", key), 201);
    expect(ok(await add(cards, "editor", key), 201)).toEqual(first);
    const board = await read("editor");
    expect(board.items.map((item: { kind: string }) => item.kind)).toEqual(["deliverable", "task", "note"]);
    expect(board.items[0]).toMatchObject({ ref: { id: shown.deliverableId }, ...box, rowVersion: 0 });
    expect(board.items[2]).toMatchObject({ ref: null, noteText: "team secret" });
    expect(JSON.stringify(board)).not.toContain("Hero");
  });

  it("takes only what is of the project and the caller sees, with one answer for the rest", async () => {
    await clear();
    const foreign = await handle.db.select().from(deliverables).where(eq(deliverables.workspaceId, "b")).limit(1);
    const gone = await world();
    await handle.db.update(deliverables).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(deliverables.id, gone.deliverableId));
    const other = await world();
    const refused: Card[] = [
      { kind: "deliverable", ref: { id: randomUUID() } },
      { kind: "deliverable", ref: { id: foreign[0]?.id ?? randomUUID() } },
      { kind: "deliverable", ref: { id: gone.deliverableId } },
      { kind: "deliverable", ref: { id: other.deliverableId, versionId: gone.versionId } },
      { kind: "task", ref: { id: randomUUID() } },
      { kind: "comment", ref: { id: randomUUID() } },
    ];
    const bodies = new Set<string>();
    for (const card of refused) {
      const answer = await add([card]);
      expect(outcome(answer), JSON.stringify(card)).toEqual([404, "CANVAS_TARGET_NOT_FOUND"]);
      bodies.add((answer.json() as { message: string }).message);
    }
    expect(bodies.size).toBe(1);
    expect((await read()).items).toEqual([]);
  });

  it("answers 404 to staff who only hold a task there, and nobody outside reads it", async () => {
    await clear();
    const [card] = await added([note()]);
    const calls = [
      ["GET", `${at}/canvas`],
      ["POST", `${at}/canvas/items`, { items: [{ ...box, ...note() }] }],
      ["PATCH", `${at}/canvas/items`, { items: [{ id: card!.id, expectedRowVersion: 0, x: 1 }] }],
      ["DELETE", `${at}/canvas/items`, { ids: [card!.id] }],
      ["POST", `${at}/canvas/edges`, { fromItemId: card!.id, toItemId: randomUUID() }],
      ["GET", `${at}/canvas/publications/preview`],
      ["POST", `${at}/canvas/publications`, {}],
      ["GET", `${at}/canvas/comments`],
      ["POST", `${at}/canvas/comments`, { body: "hi" }],
    ] as const;
    for (const [method, url, body] of calls) {
      expect((await as("writer", method, url, body)).statusCode, `writer ${method} ${url}`).toBe(404);
      expect((await as("client", method, url, body)).statusCode, `client ${method} ${url}`).toBe(403);
    }
    expect((await publish("editor")).statusCode).toBe(403);
    expect((await read()).items).toHaveLength(1);
  });

  it("moves many cards in one write, each answered for itself", async () => {
    await clear();
    const [a, b, c] = await added([note("a"), note("b"), note("c")]);
    const move = (items: object[]) => as("editor", "PATCH", `${at}/canvas/items`, { items });
    const gone = randomUUID();
    const first = ok(await move([{ id: a!.id, expectedRowVersion: 0, x: 10 }, { id: b!.id, expectedRowVersion: 4, x: 20 }, { id: gone, expectedRowVersion: 0, x: 1 }]));
    expect(first.items).toMatchObject([
      { id: a!.id, status: "ok", item: { x: 10, rowVersion: 1 } },
      { id: b!.id, status: "stale", item: { x: 0, rowVersion: 0 } },
      { id: gone, status: "gone" },
    ]);
    ok(await move([{ id: c!.id, expectedRowVersion: 0, before: a!.id }, { id: b!.id, expectedRowVersion: 0, noteText: "bee", tone: "two" }]));
    const board = await read();
    expect(board.items.map((item: { noteText: string }) => item.noteText)).toEqual(["c", "a", "bee"]);
    expect(board.items[2]).toMatchObject({ tone: "two" });

    const two = () => move([{ id: a!.id, expectedRowVersion: 1, x: 1 }]);
    const [one, other] = await inOrder({ table: "canvases", id: board.canvas.id, lock: "FOR UPDATE" }, two, two);
    expect([ok(one).items[0].status, ok(other).items[0].status].sort()).toEqual(["ok", "stale"]);
    expect(await queriesOf(() => move([{ id: a!.id, expectedRowVersion: 9, x: 1 }]))).toBe(
      await queriesOf(() => move([a, b, c].map((card) => ({ id: card!.id, expectedRowVersion: 9, x: 1 })))),
    );
  });

  it("takes arrows with a card, and counts what was removed", async () => {
    await clear();
    const [a, b] = await added([note("a"), note("b")]);
    await arrow(a!.id, b!.id);
    const removed = ok(await as("editor", "DELETE", `${at}/canvas/items`, { ids: [a!.id, randomUUID()] }));
    expect(removed.removed).toEqual([a!.id]);
    expect(await handle.db.select().from(canvasEdges).where(eq(canvasEdges.fromItemId, a!.id))).toEqual([]);
    const [logged] = await handle.db.select().from(auditLogs).where(eq(auditLogs.action, "canvas.items_deleted")).orderBy(asc(auditLogs.createdAt));
    expect(logged!.metadata).toMatchObject({ count: 1 });
  });

  it("changes and removes an arrow by its row version", async () => {
    await clear();
    const [a, b] = await added([note("a"), note("b")]);
    const edge = await arrow(a!.id, b!.id);
    expect(outcome(await as("pm", "PATCH", `${at}/canvas/edges/${edge.id}`, { expectedRowVersion: 3, label: "x" }))).toEqual([409, "STALE_RESOURCE"]);
    expect(ok(await as("pm", "PATCH", `${at}/canvas/edges/${edge.id}`, { expectedRowVersion: 0, style: "line" })).edge).toMatchObject({ style: "line", rowVersion: 1 });
    ok(await as("pm", "DELETE", `${at}/canvas/edges/${edge.id}?expectedRowVersion=1`));
    expect((await read()).edges).toEqual([]);
    expect(outcome(await as("pm", "POST", `${at}/canvas/edges`, { fromItemId: a!.id, toItemId: randomUUID() }))).toEqual([404, "CANVAS_ITEM_NOT_FOUND"]);
  });

  it("loses the cards of a script that is moved to another project", async () => {
    await clear();
    const s = await script();
    const [card, note_] = await added([{ kind: "script", ref: { id: s.scriptId } }, note()]);
    await arrow(card!.id, note_!.id);
    const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, s.scriptId));
    ok(await as("pm", "PATCH", `/scripts/${s.scriptId}`, { projectId: null, expectedRowVersion: row!.rowVersion }));
    const board = await read();
    expect(board.items.map((item: { id: string }) => item.id)).toEqual([note_!.id]);
    expect(board.edges).toEqual([]);
  });

  /** Cards with chosen ids, written in the order given: a delete that names no order meets them that way. */
  async function seeded(cards: readonly (readonly [number, string | null])[]) {
    await clear();
    await added([note()]);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT));
    await handle.db.delete(canvasItems).where(eq(canvasItems.canvasId, canvas!.id));
    const id = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
    for (const [n, scriptId] of cards) {
      await handle.db.insert(canvasItems).values({
        id: id(n), workspaceId: "a", projectId: PROJECT, canvasId: canvas!.id, x: n * 400, y: 0, width: 320, height: 180, stackKey: `a${n}`,
        ...(scriptId ? { kind: "script" as const, scriptId } : { kind: "note" as const, noteText: "n" }),
      });
    }
    return { canvasId: canvas!.id, id };
  }

  it("takes a moved script's cards in the order a move of cards takes them", async () => {
    const s = await script();
    const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, s.scriptId));
    // A < C < B by id; B is written first.
    const { id } = await seeded([[3, s.scriptId], [1, s.scriptId], [2, null]]);
    const [patched, moved] = await inOrder(
      { table: "canvas_items", id: id(2) },
      () => as("editor", "PATCH", `${at}/canvas/items`, { items: [1, 2, 3].map((n) => ({ id: id(n), expectedRowVersion: 0, y: 9 })) }),
      () => as("pm", "PATCH", `/scripts/${s.scriptId}`, { projectId: null, expectedRowVersion: row!.rowVersion }),
    );
    expect([patched.statusCode, moved.statusCode], patched.body + moved.body).toEqual([200, 200]);
    expect((await read()).items.map((item: { id: string }) => item.id)).toEqual([id(2)]);
  });

  it("removes cards whose arrows point at each other's without a deadlock", async () => {
    // A, B, C, D and X.
    const { canvasId, id } = await seeded([[1, null], [2, null], [3, null], [4, null], [5, null]]);
    const edge = (n: number) => `00000000-0000-4000-b000-${String(n).padStart(12, "0")}`;
    for (const [n, from, to] of [[1, 1, 2], [2, 2, 1], [3, 3, 5], [4, 4, 5]] as const) {
      await handle.db.insert(canvasEdges).values({ id: edge(n), workspaceId: "a", canvasId, fromItemId: id(from), toItemId: id(to) });
    }
    const [first, second] = await inOrder(
      { table: "canvas_edges", id: [edge(3), edge(4)] },
      () => as("pm", "DELETE", `${at}/canvas/items`, { ids: [id(1), id(3)] }),
      () => as("editor", "DELETE", `${at}/canvas/items`, { ids: [id(2), id(4)] }),
    );
    expect([first.statusCode, second.statusCode], first.body + second.body).toEqual([200, 200]);
    expect((await read()).edges).toEqual([]);
  });

  it("loses the card of a note on a script that is moved away", async () => {
    await clear();
    const s = await script();
    const said = ok(await as("pm", "POST", `/scripts/${s.scriptId}/comments`, { body: "Tighten this", blockId: "block-1" }), 201);
    await added([{ kind: "comment", ref: { id: said.comment.id } }, note("stays")]);
    const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, s.scriptId));
    ok(await as("pm", "PATCH", `/scripts/${s.scriptId}`, { projectId: null, expectedRowVersion: row!.rowVersion }));
    expect((await read()).items.map((item: { kind: string }) => item.kind)).toEqual(["note"]);
  });

  it("holds 2,000 cards, however two adds arrive", async () => {
    await clear();
    const [first] = await added([note()]);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT));
    const [row] = await handle.db.select().from(canvasItems).where(eq(canvasItems.id, first!.id));
    await handle.db.insert(canvasItems).values(Array.from({ length: CANVAS_ITEM_LIMIT - 2 }, () => ({ ...row!, id: randomUUID() })));
    for (const firstLeads of ORDERS) {
      const one = () => add([note("one")]);
      const two = () => add([note("two")], "editor");
      const results = await inOrder({ table: "canvases", id: canvas!.id }, firstLeads ? one : two, firstLeads ? two : one);
      expect(results.map((answer) => answer.statusCode)).toEqual([201, 409]);
      expect(outcome(results[1])).toEqual([409, "CANVAS_LIMIT"]);
      expect((await read()).items).toHaveLength(CANVAS_ITEM_LIMIT);
      await handle.db.delete(canvasItems).where(eq(canvasItems.id, (json(results[0]).items[0] as { id: string }).id));
    }
  }, 60_000);

  it("takes a video while it is being decided on, in either order, without a deadlock", async () => {
    await clear();
    await added([note()]);
    for (let round = 0; round < 3; round++) {
      for (const addLeads of ORDERS) {
        const w = await world({ uploader: "editor" });
        const other = await world({ uploader: "editor" });
        const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
        // The batch names its targets in the reverse of the order they are locked in.
        const batch = () => add([{ kind: "task", ref: { id: w.taskId } }, videoCard(other), videoCard(w)]);
        const decision = () => decide("pm", requestId);
        const [a, b] = await inOrder(
          { table: "deliverables", id: w.deliverableId, lock: "FOR UPDATE" },
          addLeads ? batch : decision,
          addLeads ? decision : batch,
        );
        expect([a.statusCode, b.statusCode].sort(), a.body + b.body).toEqual([201, 201]);
        expect(await decisionsOf(requestId)).toHaveLength(1);
      }
    }
  }, 120_000);

  const boardId = async () => (await handle.db.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, PROJECT)))[0]!.id;

  it("takes a script that is being moved away only if it gets there first, and then loses the card", async () => {
    for (const addLeads of ORDERS) {
      await clear();
      await added([note()]);
      const s = await script();
      const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, s.scriptId));
      const adding = () => add([{ kind: "script", ref: { id: s.scriptId } }]);
      const moving = () => as("pm", "PATCH", `/scripts/${s.scriptId}`, { projectId: null, expectedRowVersion: row!.rowVersion });
      const held = { table: "scripts", id: s.scriptId } as const;
      const [added_, moved] = addLeads ? await inOrder(held, adding, moving) : (await inOrder(held, moving, adding)).reverse();
      expect(moved!.statusCode, moved!.body).toBe(200);
      expect(outcome(added_!)[0]).toBe(addLeads ? 201 : 404);
      expect((await read()).items.map((item: { kind: string }) => item.kind)).toEqual(["note"]);
    }
  });

  /**
   * `first` runs until it is about to write `table`, which is held against writes; `second` then
   * runs until it is done or is waiting for `first`. Both commit once the table is let go.
   */
  async function heldAt<A, B>(table: "canvas_items" | "audit_logs", first: () => PromiseLike<A>, second: () => PromiseLike<B>): Promise<[A, B]> {
    // Only the owner may lock the audit log, which the app may only add to.
    const client = await ownerPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(`LOCK TABLE ${table} IN SHARE MODE`);
      const a = Promise.resolve(first());
      await waitForLockWaits(handle.pool, 1);
      const b = Promise.resolve(second());
      await Promise.race([b, waitForLockWaits(handle.pool, 2)]);
      await client.query("COMMIT");
      return await Promise.all([a, b]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  it("never leaves the card of a note on a script behind when the script is moved as it is added", async () => {
    for (const addLeads of ORDERS) {
      await clear();
      await added([note("stays")]);
      const s = await script();
      const said = ok(await as("pm", "POST", `/scripts/${s.scriptId}/comments`, { body: "Tighten this", blockId: "block-1" }), 201);
      const [row] = await handle.db.select().from(scripts).where(eq(scripts.id, s.scriptId));
      const adding = () => add([{ kind: "comment", ref: { id: said.comment.id } }]);
      const moving = () => as("pm", "PATCH", `/scripts/${s.scriptId}`, { projectId: null, expectedRowVersion: row!.rowVersion });
      // The add is held before its card is written; the move, after it has cleared the boards.
      const [added_, moved] = addLeads ? await heldAt("canvas_items", adding, moving) : (await heldAt("audit_logs", moving, adding)).reverse();
      expect(moved!.statusCode, moved!.body).toBe(200);
      expect(added_!.statusCode, added_!.body).toBe(addLeads ? 201 : 404);
      expect((await read()).items.map((item: { kind: string }) => item.kind), `add leads: ${addLeads}`).toEqual(["note"]);
    }
  });

  it("leaves no arrow to a card removed while it was being drawn", async () => {
    for (const drawLeads of ORDERS) {
      await clear();
      const [from, to] = await added([note(), note("other", 400)]);
      const draw = () => as("pm", "POST", `${at}/canvas/edges`, { fromItemId: from!.id, toItemId: to!.id });
      const remove = () => as("editor", "DELETE", `${at}/canvas/items`, { ids: [to!.id] });
      const held = { table: "canvases", id: await boardId() } as const;
      const [drawn, removed] = drawLeads ? await inOrder(held, draw, remove) : (await inOrder(held, remove, draw)).reverse();
      expect(removed!.statusCode, removed!.body).toBe(200);
      expect(drawn!.statusCode, drawn!.body).toBe(drawLeads ? 201 : 404);
      expect((await read()).edges).toEqual([]);
    }
  });

  it("publishes one state of a board that is being moved", async () => {
    for (const publishLeads of ORDERS) {
      await clear();
      const { shown } = await videos();
      const other = await world();
      const [a, b] = await added([videoCard(shown), videoCard(other, 400)]);
      const move = () =>
        as("editor", "PATCH", `${at}/canvas/items`, { items: [{ id: a!.id, expectedRowVersion: 0, x: 1_000 }, { id: b!.id, expectedRowVersion: 0, x: 1_900 }] });
      const held = { table: "canvases", id: await boardId() } as const;
      const [made, moved] = publishLeads ? await inOrder(held, () => publish(), move) : (await inOrder(held, move, () => publish())).reverse();
      expect([made!.statusCode, moved!.statusCode]).toEqual([201, 200]);
      const seen = ok(await portal()).items.map((item: { x: number }) => item.x);
      expect(seen.sort((left: number, right: number) => left - right)).toEqual(publishLeads ? [0, 400] : [0, 900]);
    }
  });

  it("never gives the client a video hidden while it was being published", async () => {
    for (const publishLeads of ORDERS) {
      await clear();
      const { shown } = await videos();
      const other = await world();
      await added([videoCard(shown), videoCard(other, 400)]);
      const [version] = await handle.db.select().from(versions).where(eq(versions.id, shown.versionId));
      const hide = () => as("pm", "PATCH", `/videos/versions/${shown.versionId}/visibility`, { isClientVisible: false, expectedRowVersion: version!.rowVersion });
      const held = { table: "deliverables", id: shown.deliverableId } as const;
      const [made, hidden_] = publishLeads ? await inOrder(held, () => publish(), hide) : (await inOrder(held, hide, () => publish())).reverse();
      expect([made!.statusCode, hidden_!.statusCode], made!.body + hidden_!.body).toEqual([201, 200]);
      const seen = await portal();
      expect(ok(seen).items).toHaveLength(1);
      expect(seen.body).not.toContain(shown.deliverableId);
    }
  });

  it("answers a client whose access is being removed until the removal commits, and 404 from then", async () => {
    await clear();
    const { shown } = await videos();
    await added([videoCard(shown)]);
    await published();
    const [grant] = await handle.db.select().from(clientProjectAccess).where(eq(clientProjectAccess.projectId, PROJECT));
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM client_project_access WHERE id = $1 FOR UPDATE", [grant!.id]);
      const removal = Promise.resolve(as("owner", "PUT", `${at}/client-access`, { memberId: grant!.memberId, granted: false }));
      await waitForLockWaits(handle.pool, 1);
      expect((await portal()).statusCode).toBe(200);
      await client.query("COMMIT");
      expect((await removal).statusCode).toBe(200);
      expect((await portal()).statusCode).toBe(404);
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await handle.db.insert(clientProjectAccess).values(grant!).onConflictDoNothing();
    }
  });
});

describe("publishing", () => {
  it("keeps only what the client can see, with the arrows that have both ends, from the origin", async () => {
    await clear();
    const { shown, hidden } = await videos();
    const s = await script();
    const [v, b, h, n] = await added([
      { ...videoCard(shown, 500), y: 40 },
      { kind: "script_block", ref: { id: s.scriptId, blockId: "block-1" }, x: 900, y: 100 },
      videoCard(hidden, 1300),
      note("client must not read this", 1700),
    ]);
    await arrow(v!.id, b!.id, "secret label");
    await arrow(v!.id, h!.id);
    await arrow(n!.id, b!.id);

    const preview = ok(await as("pm", "GET", `${at}/canvas/publications/preview`));
    expect([preview.items.length, preview.hidden]).toEqual([2, 2]);
    expect((await portal()).statusCode).toBe(404);
    const publication = await published();
    expect(publication.number).toBe(1);

    const stored = await handle.db.select().from(canvasPublicationItems).where(eq(canvasPublicationItems.publicationId, publication.id));
    expect(stored.map((row) => [row.ordinal, row.kind, row.x, row.y, row.versionId ?? row.scriptVersionId])).toEqual([
      [0, "deliverable", 0, 0, shown.versionId],
      [1, "script_block", 400, 60, s.versionId],
    ]);
    const edges = await handle.db.select().from(canvasPublicationEdges).where(eq(canvasPublicationEdges.publicationId, publication.id));
    expect(edges.map((edge) => [edge.fromOrdinal, edge.toOrdinal])).toEqual([[0, 1]]);

    const answer = await portal();
    const seen = ok(answer);
    expect(seen).toMatchObject({ number: 1, edges: [{ from: 0, to: 1, style: "arrow" }] });
    expect(seen.items).toMatchObject([
      { ordinal: 0, kind: "deliverable", view: { deliverableId: shown.deliverableId, versionId: shown.versionId, name: "Hero" } },
      { ordinal: 1, kind: "script_block", view: { versionId: s.versionId, type: "paragraph", text: "Hello there" } },
    ]);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT));
    for (const secret of ["client must not read", "secret label", "team secret", hidden.deliverableId, canvas!.id, v!.id, b!.id, "createdBy", "rowVersion", "noteText"]) {
      expect(answer.body, secret).not.toContain(secret);
    }
    expect((await read()).canvas.publication).toMatchObject({ number: 1 });
  });

  it("drops a card, with its arrows, the moment the client may no longer see it", async () => {
    await clear();
    const { shown } = await videos();
    const s = await script();
    const [v, b] = await added([videoCard(shown), { kind: "script_block", ref: { id: s.scriptId, blockId: "block-1" }, x: 400 }]);
    await arrow(v!.id, b!.id);
    await published();
    const kinds = async () => {
      const seen = ok(await portal());
      return [seen.items.map((item: { kind: string }) => item.kind), seen.edges.length];
    };
    expect(await kinds()).toEqual([["deliverable", "script_block"], 1]);

    for (const [hide, restore] of [
      [{ isClientVisible: false }, { isClientVisible: true }],
      [{ deletedAt: new Date(), purgeAfter: new Date() }, { deletedAt: null, purgeAfter: null }],
    ]) {
      await handle.db.update(versions).set(hide!).where(eq(versions.id, shown.versionId));
      expect(await kinds()).toEqual([["script_block"], 0]);
      await handle.db.update(versions).set(restore!).where(eq(versions.id, shown.versionId));
    }
    for (const [hide, restore] of [
      [{ isArchived: true }, { isArchived: false }],
      [{ deletedAt: new Date(), purgeAfter: new Date() }, { deletedAt: null, purgeAfter: null }],
    ]) {
      await handle.db.update(deliverables).set(hide!).where(eq(deliverables.id, shown.deliverableId));
      expect(await kinds()).toEqual([["script_block"], 0]);
      await handle.db.update(deliverables).set(restore!).where(eq(deliverables.id, shown.deliverableId));
    }
    for (const [hide, restore] of [
      [{ archivedAt: new Date() }, { archivedAt: null }],
      [{ deletedAt: new Date() }, { deletedAt: null }],
    ]) {
      await handle.db.update(scripts).set(hide as object).where(eq(scripts.id, s.scriptId));
      expect(await kinds()).toEqual([["deliverable"], 0]);
      await handle.db.update(scripts).set(restore as object).where(eq(scripts.id, s.scriptId));
    }
    await handle.db.update(scriptVersions).set({ isClientVisible: false }).where(eq(scriptVersions.id, s.versionId));
    expect(await kinds()).toEqual([["deliverable"], 0]);
  });

  it("costs as many queries to preview and to read for eight cards as for one", async () => {
    await clear();
    const cost = async () => {
      await published();
      return [await queriesOf(async () => ok(await as("pm", "GET", `${at}/canvas/publications/preview`))), await queriesOf(async () => ok(await portal())), await queriesOf(async () => read())];
    };
    const cards = async () => [videoCard(await world()), { kind: "script", ref: { id: (await script()).scriptId } }];
    await added(await cards());
    const few = await cost();
    await added([...(await cards()), ...(await cards()), ...(await cards())]);
    expect(await cost()).toEqual(few);
    expect(few.every((count) => count > 0)).toBe(true);
  });

  it("is refused when nothing can be shown", async () => {
    await clear();
    await added([note()]);
    expect(outcome(await publish())).toEqual([422, "CANVAS_NOTHING_VISIBLE"]);
  });

  it("shows the newest publication only, and none once withdrawn", async () => {
    await clear();
    const { shown } = await videos();
    await added([videoCard(shown)]);
    const first = await published();
    const talk = ok(await as("client", "POST", `/canvas-publications/${first.id}/comments`, { body: "about the first", ...(await onCard(0)) }), 201);
    expect(talk.comment).toMatchObject({ ordinal: 0, plainText: "about the first" });
    const second = await published();
    expect(ok(await portal()).number).toBe(2);
    expect((await as("client", "GET", `/canvas-publications/${first.id}/comments`)).statusCode).toBe(404);
    expect((await as("pm", "GET", `/canvas-publications/${first.id}/comments`)).statusCode).toBe(200);
    expect((await as("editor", "POST", `${at}/canvas/publications/${second.id}/withdraw`, {})).statusCode).toBe(403);
    ok(await as("pm", "POST", `${at}/canvas/publications/${second.id}/withdraw`, {}));
    expect((await portal()).statusCode).toBe(404);
    expect((await as("client", "POST", `/canvas-publications/${second.id}/comments`, { body: "late" })).statusCode).toBe(404);
  });

  it("opens to a guest of the canvas link exactly what is published, and its videos", async () => {
    await clear();
    const { shown } = await videos();
    const beside = await world();
    await added([videoCard(shown), note("never for a guest")]);
    const share = () => as("pm", "POST", "/share-links", { scope: "canvas", projectId: PROJECT, mode: "review", canApprove: true });
    expect(outcome(await share())).toEqual([422, "EMPTY_SCOPE"]);
    await published();
    const made = ok(await share(), 201);
    const opened = await app.inject({ method: "GET", url: `/api/v1/share/${made.token}`, headers: HEADERS });
    const body = ok(opened);
    expect(body.canvas.items.map((item: { view: { versionId: string } }) => item.view.versionId)).toEqual([shown.versionId]);
    for (const hidden of ["never for a guest", beside.deliverableId, beside.versionId]) expect(opened.body).not.toContain(hidden);

    const browser = new Browser();
    expect((await browser.enter(made.token, { name: "Gina", email: "gina@client.test" })).statusCode).toBe(200);
    expect((await browser.comment(made.token, shown.versionId)).statusCode).toBe(201);
    expect((await browser.comment(made.token, beside.versionId)).statusCode).toBe(404);
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, made.shareLink.id));
    expect(link).toMatchObject({ scopeType: "canvas", deliverableId: null, projectId: null });
    // The registry lists it, names it, hands out its address and closes it like any other link.
    const listed = ok(await as("pm", "GET", `/share-links?projectId=${PROJECT}`)).shareLinks.find((row: { id: string }) => row.id === made.shareLink.id);
    expect(listed).toMatchObject({ scope: "canvas", _perm: { actions: expect.arrayContaining(["view"]) } });
    ok(await as("pm", "GET", `/share-links/${made.shareLink.id}`));
    ok(await as("pm", "GET", `/share-links/${made.shareLink.id}/url`));
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, shown.versionId));
    expect((await browser.comment(made.token, shown.versionId)).statusCode).toBe(404);
  });

  it("counts for outsiders only the cards they are shown, so nothing tells one is missing", async () => {
    await clear();
    const [first, middle, last] = [await world(), await world(), await world()];
    const [a, b, c] = await added([videoCard(first), videoCard(middle, 400), videoCard(last, 800)]);
    await arrow(a!.id, c!.id);
    await arrow(b!.id, c!.id);
    const publication = await published();
    const notes = `/canvas-publications/${publication.id}/comments`;
    for (const [body, ordinal] of [["on the middle", 1], ["on the last", 2]] as const) {
      ok(await as("pm", "POST", notes, { body, ordinal, pin: { x: 0.5, y: 0.5, space: "item" }, visibility: "client" }), 201);
    }
    const token = ok(await as("pm", "POST", "/share-links", { scope: "canvas", projectId: PROJECT, mode: "review" }), 201).token as string;
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, middle.versionId));

    const places = (rows: { ordinal: number | null; pin?: unknown; plainText: string }[]) => rows.map((row) => [row.plainText, row.ordinal]);
    const seen = ok(await portal());
    expect(seen.items.map((item: { ordinal: number }) => item.ordinal)).toEqual([0, 1]);
    expect(seen.edges).toEqual([{ from: 0, to: 1, style: "arrow" }]);
    const theirs = ok(await as("client", "GET", notes)).comments;
    expect(places(theirs)).toEqual([["on the middle", null], ["on the last", 1]]);
    expect(theirs.map((row: { pin: unknown }) => row.pin)).toEqual([null, { x: 0.5, y: 0.5, space: "item" }]);
    const guest = ok(await app.inject({ method: "GET", url: `/api/v1/share/${token}`, headers: HEADERS })).canvas;
    expect(guest.items.map((item: { ordinal: number }) => item.ordinal)).toEqual([0, 1]);
    expect(guest.edges).toEqual([{ from: 0, to: 1, style: "arrow" }]);
    expect(places(guest.comments)).toEqual([["on the middle", null], ["on the last", 1]]);

    // The client counts as they are shown; what is kept is the publication's own number.
    const lastCard = await onCard(1);
    expect(outcome(await as("client", "POST", notes, { body: "there is no third", ...lastCard, ordinal: 2 }))).toEqual([409, "CANVAS_CARD_CHANGED"]);
    expect(ok(await as("client", "POST", notes, { body: "mine", ...lastCard }), 201).comment.ordinal).toBe(1);
    expect(await handle.db.select({ ordinal: comments.canvasOrdinal }).from(comments).where(eq(comments.plainText, "mine"))).toEqual([{ ordinal: 2 }]);
  });

  it("refuses a client's note on a card that is no longer where they saw it, and saves nothing", async () => {
    await clear();
    const [first, middle, last] = [await world(), await world(), await world()];
    await added([videoCard(first), videoCard(middle, 400), videoCard(last, 800)]);
    const publication = await published();
    const notes = `/canvas-publications/${publication.id}/comments`;
    // The page was loaded with all three.
    const loaded = ok(await portal()).items as { cardToken: string }[];
    expect(new Set(loaded.map((item) => item.cardToken)).size).toBe(3);
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, middle.versionId));

    const say = (body: string, card: object) => as("client", "POST", notes, { body, ...card });
    // The hidden card's place is now the last card's, and that one's place is gone.
    expect(outcome(await say("about the middle", { ordinal: 1, cardToken: loaded[1]!.cardToken }))).toEqual([409, "CANVAS_CARD_CHANGED"]);
    expect(outcome(await say("about the last", { ordinal: 2, cardToken: loaded[2]!.cardToken }))).toEqual([409, "CANVAS_CARD_CHANGED"]);
    expect(outcome(await say("no token", { ordinal: 1 }))).toEqual([409, "CANVAS_CARD_CHANGED"]);
    expect(await handle.db.select().from(comments).where(eq(comments.canvasPublicationId, publication.id))).toEqual([]);

    // Read again, the same card carries the same token and takes the note.
    const again = ok(await portal()).items as { cardToken: string }[];
    expect(again.map((item) => item.cardToken)).toEqual([loaded[0]!.cardToken, loaded[2]!.cardToken]);
    ok(await say("about the last", { ordinal: 1, cardToken: loaded[2]!.cardToken }), 201);
    expect(await handle.db.select({ ordinal: comments.canvasOrdinal }).from(comments).where(eq(comments.canvasPublicationId, publication.id))).toEqual([{ ordinal: 2 }]);
  });

  it("makes a card's token from what the client is shown, and nothing it could tell them more by", async () => {
    await clear();
    const { shown } = await videos();
    const s0 = await script();
    const b = await board();
    await added([videoCard(shown), { kind: "script_block", ref: { id: s0.scriptId, blockId: "block-1" }, x: 400 }, { kind: "storyboard_frame", ref: { id: b.frameId }, x: 800 }]);
    await published();
    const items = ok(await portal()).items;
    for (const item of items) expect(item.cardToken).toMatch(/^[0-9a-f]{64}$/);
    // The name of a video can change under a page without the card being another one.
    await handle.db.update(deliverables).set({ name: "Renamed" }).where(eq(deliverables.id, shown.deliverableId));
    expect(ok(await portal()).items.map((item: { cardToken: string }) => item.cardToken)).toEqual(items.map((item: { cardToken: string }) => item.cardToken));
  });

  it("shares a note on a publication with the client, and answers their resolve with their own", async () => {
    await clear();
    const [first, second] = [await world(), await world()];
    await added([videoCard(first), videoCard(second, 400)]);
    const publication = await published();
    const notes = `/canvas-publications/${publication.id}/comments`;
    const kept = ok(await as("pm", "POST", notes, { body: "for the team first", ordinal: 1 }), 201).comment;
    const shared = ok(await as("pm", "PATCH", `/comments/${kept.id}/audience`, { audience: "client" }));
    expect(shared.comment).toMatchObject({ id: kept.id, audience: "client" });
    // Which of them read it is not written down, so it stays with them.
    expect(outcome(await as("pm", "PATCH", `/comments/${kept.id}/audience`, { audience: "internal" }))).toEqual([409, "COMMENT_SEEN"]);

    const mine = ok(await as("client", "POST", notes, { body: "mine", ...(await onCard(1)) }), 201).comment;
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, first.versionId));
    for (const verb of ["resolve", "reopen"]) {
      const answered = ok(await as("client", "POST", `/comments/${mine.id}/${verb}`));
      expect(answered.comment, verb).toMatchObject({ id: mine.id, plainText: "mine", ordinal: 0 });
      expect(answered.comment).not.toHaveProperty("itemId");
      expect(answered.comment).not.toHaveProperty("visibility");
    }
  });

  /** A board published to the client, with one frame and its picture. */
  async function board() {
    const [storyboardId, frameId, imageId, versionId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const imageKey = `workspaces/a/storyboards/${storyboardId}/${imageId}/display.webp`;
    const { db } = handle;
    await db.insert(storyboards).values({ id: storyboardId, workspaceId: "a", projectId: PROJECT, title: "Board" });
    await db.insert(storyboardImages).values({ id: imageId, workspaceId: "a", storyboardId, originalObjectKey: `workspaces/a/storyboards/${storyboardId}/${imageId}/original`, displayObjectKey: imageKey, sizeBytes: 1, status: "ready" });
    await db.insert(storyboardFrames).values({ id: frameId, workspaceId: "a", storyboardId, position: "a0", imageId });
    await db.insert(storyboardVersions).values({ id: versionId, workspaceId: "a", storyboardId, versionNumber: 1, title: "Board", aspectRatio: "16:9", label: "v1", publishedById: ids.pm, isClientVisible: true });
    await db.insert(storyboardVersionFrames).values({ workspaceId: "a", storyboardId, storyboardVersionId: versionId, frameId, ordinal: 0, shotNumber: "1", caption: "Door", imageId });
    return { storyboardId, frameId, imageId, versionId, imageKey };
  }

  it("checks a published frame again on every read, and signs no key of elsewhere", async () => {
    await clear();
    const b = await board();
    await added([{ kind: "storyboard_frame", ref: { id: b.frameId } }]);
    await published();
    const shown = async () => ok(await portal()).items.map((item: { view: { imageUrl: string | null } }) => item.view.imageUrl);
    expect(await shown()).toEqual([`https://signed.test/${b.imageKey}`]);

    const { db } = handle;
    const changes = [
      (on: boolean) => db.update(storyboardVersions).set({ isClientVisible: !on }).where(eq(storyboardVersions.id, b.versionId)),
      (on: boolean) => db.update(storyboards).set({ archivedAt: on ? new Date() : null }).where(eq(storyboards.id, b.storyboardId)),
      (on: boolean) => db.update(storyboardFrames).set({ deletedAt: on ? new Date() : null }).where(eq(storyboardFrames.id, b.frameId)),
    ];
    for (const [at, change] of changes.entries()) {
      await change(true);
      expect(await shown(), `change ${at}`).toEqual([]);
      await change(false);
      expect(await shown(), `change ${at} undone`).toHaveLength(1);
    }

    await db.update(storyboardImages).set({ displayObjectKey: `workspaces/b/storyboards/${b.storyboardId}/${b.imageId}/display.webp` }).where(eq(storyboardImages.id, b.imageId));
    expect(await shown()).toEqual([null]);
  });

  it("refuses a pin outside its card", async () => {
    await clear();
    const { shown } = await videos();
    await added([videoCard(shown)]);
    const publication = await published();
    const card = await onCard(0);
    const pinned = (x: number, space: string) => as("client", "POST", `/canvas-publications/${publication.id}/comments`, { body: "here", ...card, pin: { x, y: 0.5, space } });
    expect((await pinned(1.5, "item")).statusCode).toBe(400);
    expect((await pinned(-0.1, "item")).statusCode).toBe(400);
    expect((await pinned(1.5, "board")).statusCode).toBe(201);
  });

  it("tells the client of a publication only when asked to, and names nothing on it", async () => {
    await clear();
    const { shown, hidden } = await videos();
    await added([videoCard(shown), videoCard(hidden, 400), note("never in a mail", 800)]);
    const told = async (publicationId: string) => {
      const [event] = (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.type, "canvas.published"))).filter((row) => (row.payload as { publicationId: string }).publicationId === publicationId);
      const mails: OutgoingEmail[] = [];
      await consumeInbox({ db: handle.db }, consumerEventOf(event!));
      await consumeEmail({ db: handle.db, deliver: async (mail) => (mails.push(mail), {}) }, consumerEventOf(event!));
      return { mails };
    };
    const rows = async () => handle.db.select().from(notifications).where(eq(notifications.action, "canvas.published"));

    const quiet = await published();
    expect((await told(quiet.id)).mails).toEqual([]);
    expect(await rows()).toEqual([]);

    const loud = ok(await as("pm", "POST", `${at}/canvas/publications`, { tellClient: true }), 201).publication as { id: string };
    const { mails } = await told(loud.id);
    const written = await rows();
    expect(written.map((row) => [row.userId, row.linkUrl, row.targetType, row.targetId])).toEqual([[ids.client, `/portal/projects/${PROJECT}/canvas`, "project", PROJECT]]);
    expect(mails.map((mail) => mail.userId)).toEqual([ids.client]);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT));
    const words = JSON.stringify([written.map((row) => [row.title, row.body]), mails.map((mail) => [mail.subject, mail.body])]);
    for (const secret of ["Hero", "never in a mail", hidden.deliverableId, hidden.versionId, canvas!.id]) expect(words).not.toContain(secret);
    expect(ok(await as("client", "GET", "/inbox?tab=updates")).items[0]).toMatchObject({ available: true, linkUrl: `/portal/projects/${PROJECT}/canvas` });

    // Withdrawn before the job ran: there is nothing to go and see.
    const late = ok(await as("pm", "POST", `${at}/canvas/publications`, { tellClient: true }), 201).publication as { id: string };
    ok(await as("pm", "POST", `${at}/canvas/publications/${late.id}/withdraw`, {}));
    expect((await told(late.id)).mails).toEqual([]);
    expect(await rows()).toHaveLength(1);
  });

  it("keeps the team's notes on the board from the client, and theirs from nobody", async () => {
    await clear();
    const { shown } = await videos();
    const [card] = await added([videoCard(shown)]);
    ok(await as("editor", "POST", `${at}/canvas/comments`, { body: "team talk", itemId: card!.id, pin: { x: 0.5, y: 0.5, space: "item" } }), 201);
    const publication = await published();
    ok(await as("pm", "POST", `/canvas-publications/${publication.id}/comments`, { body: "internal on the publication" }), 201);
    ok(await as("pm", "POST", `/canvas-publications/${publication.id}/comments`, { body: "for you", visibility: "client" }), 201);
    const theirs = ok(await as("client", "GET", `/canvas-publications/${publication.id}/comments`));
    expect(theirs.comments.map((comment: { plainText: string }) => comment.plainText)).toEqual(["for you"]);
    const live = ok(await as("pm", "GET", `${at}/canvas/comments`));
    expect(live.comments.map((comment: { plainText: string }) => comment.plainText)).toEqual(["team talk"]);
    expect(await handle.db.select({ canvasItemId: comments.canvasItemId }).from(comments).where(eq(comments.plainText, "team talk"))).toEqual([{ canvasItemId: card!.id }]);
  });

  it("is named in the project's tabs for staff of the project", async () => {
    const tabs = async (who: Who) => ok(await as(who, "GET", `${at}/workspace`)).tabs as string[];
    expect(await tabs("editor")).toContain("canvas");
    expect(await tabs("pm")).toContain("canvas");
  });
});

describe("sections and arrow tones", () => {
  const section = (over: object = {}) => ({ kind: "section", title: "Act one", x: 0, y: 0, width: 8000, height: 5000, ...over });
  const post = (item: object) => as("pm", "POST", `${at}/canvas/items`, { items: [item] });
  const change = (id: string, over: object, expectedRowVersion = 0) => as("editor", "PATCH", `${at}/canvas/items`, { items: [{ id, expectedRowVersion, ...over }] });

  it("adds a section with its title, larger than a card may be", async () => {
    await clear();
    const [made] = ok(await post(section({ tone: "two" })), 201).items;
    expect(made).toMatchObject({ kind: "section", title: "Act one", tone: "two", ref: null, width: 8000 });
    expect(made).not.toHaveProperty("noteText");
    expect((await read()).items[0]).not.toHaveProperty("noteText");
    for (const bad of [section({ title: undefined }), section({ title: "  " }), section({ title: "x".repeat(121) }), section({ noteText: "no" }), section({ ref: { id: randomUUID() } }), section({ width: 20_001 }), { ...note(), ...box, title: "no" }, { ...note(), ...box, width: 4001 }]) {
      expect((await post(bad)).statusCode, JSON.stringify(bad).slice(0, 90)).toBe(400);
    }
  });

  it("changes a section's title and size, and refuses either on the wrong kind", async () => {
    await clear();
    const [s] = ok(await post(section()), 201).items;
    const [card] = await added([note()]);
    expect(ok(await change(s.id, { title: "Act two", width: 20_000 })).items[0].item).toMatchObject({ title: "Act two", width: 20_000 });
    expect(outcome(await change(card!.id, { title: "no" }))).toEqual([422, "NOT_A_SECTION"]);
    expect(outcome(await change(card!.id, { width: 4001 }))).toEqual([422, "CARD_TOO_LARGE"]);
    expect(outcome(await change(s.id, { noteText: "no" }, 1))).toEqual([422, "NOT_A_NOTE"]);
  });

  it("gives an arrow a tone, and says nothing of a neutral one", async () => {
    await clear();
    const [a, b] = await added([note("a"), note("b")]);
    const made = await arrow(a!.id, b!.id);
    expect(made).not.toHaveProperty("tone");
    const toned = ok(await as("pm", "PATCH", `${at}/canvas/edges/${made.id}`, { expectedRowVersion: 0, tone: "three" })).edge;
    expect(toned).toMatchObject({ tone: "three", label: "because" });
    expect((await read()).edges[0]).toMatchObject({ tone: "three" });
    const back = ok(await as("pm", "PATCH", `${at}/canvas/edges/${made.id}`, { expectedRowVersion: 1, tone: "neutral" })).edge;
    expect(back).not.toHaveProperty("tone");
    expect(ok(await as("pm", "POST", `${at}/canvas/edges`, { fromItemId: b!.id, toItemId: a!.id, tone: "one" }), 201).edge).toMatchObject({ tone: "one" });
  });

  it("leaves sections and their arrows out of a publication, and counts none of them as hidden", async () => {
    await clear();
    const { shown } = await videos();
    const [s] = ok(await post(section({ x: -500, y: -500, title: "MARKER section" })), 201).items;
    const [card] = await added([videoCard(shown)]);
    await arrow(s.id, card!.id, "MARKER arrow");
    const preview = ok(await as("pm", "GET", `${at}/canvas/publications/preview`));
    expect(preview).toMatchObject({ items: [{ x: 0, y: 0 }], edges: [], hidden: 0 });
    await published();
    expect((await portal()).body).not.toContain("MARKER");
  });
});
