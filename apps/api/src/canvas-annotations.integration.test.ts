/**
 * The annotation layer of a publication (OV-API-SPEC §6): team only unless it is asked for,
 * and never over a card the reader is not shown.
 */
import { canvasEdges, canvasPublicationShapes, canvases, comments, eq, versions } from "@repo/db/testing";
import type { StorageClient } from "@repo/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, ownerPool } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";
import { as, HEADERS, json, startReviewsHarnessWith, stopHarness, world, type Who } from "../test/reviews-harness.js";

const storage = { presignGetObject: (key: string) => Promise.resolve(`https://signed.test/${key}`) } as unknown as StorageClient;
beforeAll(() => startReviewsHarnessWith(storage), 60_000);
afterAll(stopHarness);

const PROJECT = "project-a";
const at = "/projects/project-a";
const ok = (answer: { statusCode: number; body: string; json: () => unknown }, status = 200) => {
  expect(answer.statusCode, answer.body).toBe(status);
  return json(answer as never);
};
type Annotation = { ordinal: number; kind: string; color: string; width?: string; geometry: Record<string, unknown>; text?: string | null };

const clear = async () => {
  await handle.db.delete(comments).where(eq(comments.workspaceId, "a"));
  await handle.db.delete(canvases).where(eq(canvases.projectId, PROJECT));
};
const card = (item: object) => ok2(as("pm", "POST", `${at}/canvas/items`, { items: [{ x: 0, y: 0, width: 320, height: 180, ...item }] }));
const ok2 = async (answer: ReturnType<typeof as>) => ok(await answer, 201).items[0] as { id: string };
const video = (deliverableId: string, x: number, y = 0) => card({ kind: "deliverable", ref: { id: deliverableId }, x, y });
const draw = async (...shapes: object[]) => ok(await as("pm", "POST", `${at}/canvas/shapes`, { shapes: shapes.map((shape) => ({ color: "ink", width: "thin", ...shape })) }), 201).shapes as { id: string; rowVersion: number }[];
const word = (text: string, x: number, y: number) => ({ kind: "text", text, x, y });
const arrow = async (fromItemId: string, toItemId: string, extra: object) => ok(await as("pm", "POST", `${at}/canvas/edges`, { fromItemId, toItemId, ...extra }), 201).edge as { id: string };
const publish = (body: object = { includeAnnotations: true }, who: Who = "pm") => as(who, "POST", `${at}/canvas/publications`, body);
const preview = async () => ok(await as("pm", "GET", `${at}/canvas/publications/preview`));
const portal = () => as("client", "GET", `/portal${at}/canvas`);
const layer = async () => (ok(await portal()).annotations ?? []) as Annotation[];
const texts = (annotations: Annotation[]) => annotations.map((one) => one.text).filter(Boolean).sort();
async function guest() {
  const made = ok(await as("pm", "POST", "/share-links", { scope: "canvas", projectId: PROJECT, mode: "review" }), 201);
  return () => app.inject({ method: "GET", url: `/api/v1/share/${made.token}`, headers: HEADERS });
}

/**
 * Two videos the client sees at x 1000 and 3000, a team note at 5000, and on every one of the
 * three a word of its own; a section round the first video, and words on both arrows.
 */
async function board() {
  await clear();
  const [one, two] = [await world(), await world()];
  const a = await video(one.deliverableId, 1000, 500);
  const b = await video(two.deliverableId, 3000, 500);
  const n = await card({ kind: "note", noteText: "MARKER note", x: 5000, y: 500 });
  const section = await card({ kind: "section", title: "MARKER section", x: 900, y: 400, width: 600, height: 400, tone: "two" });
  await arrow(a.id, b.id, { label: "MARKER arrow", tone: "three" });
  await arrow(a.id, n.id, { label: "MARKER to the note" });
  await draw(word("MARKER on one", 1010, 510), word("MARKER on two", 3010, 510), word("MARKER on the note", 5010, 510), word("MARKER clear", 2000, 1500), {
    kind: "stroke",
    points: [[1100, 600], [1110, 610]],
  });
  return { one, two, a, b, n, section };
}

describe("the box off", () => {
  it("sends out nothing of the layer: no drawing, no section title, no arrow's words", async () => {
    await board();
    ok(await publish({}), 201);
    const open = await guest();
    for (const answer of [await portal(), await open(), await as("client", "GET", `/portal${at}/canvas`)]) {
      expect(answer.body).not.toContain("MARKER");
      expect(ok(answer)).not.toHaveProperty("annotations");
    }
    expect(await handle.db.select().from(canvasPublicationShapes)).toEqual([]);
  });
});

describe("the box on", () => {
  it("is shown in the preview word for word, without what lies over a card that stays", async () => {
    await board();
    const seen = await preview();
    expect(texts(seen.annotations)).toEqual(["MARKER arrow", "MARKER clear", "MARKER on one", "MARKER on two", "MARKER section"]);
    // The word on the note. The arrow to the note goes with the note and is not counted apart.
    expect(seen.annotationsLeftOut).toBe(1);
  });

  it("goes out moved to the origin, by place and name alone, to the client and to a guest", async () => {
    await board();
    ok(await publish(), 201);
    const open = await guest();
    const mine = await layer();
    expect(mine.map((one) => [one.ordinal, one.kind])).toEqual([[0, "section"], [1, "edge_label"], [2, "text"], [3, "text"], [4, "text"], [5, "stroke"]]);
    expect(mine[0]).toEqual({ ordinal: 0, kind: "section", color: "two", geometry: { x: -100, y: -100, w: 600, h: 400 }, text: "MARKER section" });
    expect(mine[1]).toEqual({ ordinal: 1, kind: "edge_label", color: "three", geometry: { from: 0, to: 1 }, text: "MARKER arrow" });
    expect(mine[2]).toEqual({ ordinal: 2, kind: "text", color: "ink", width: "thin", geometry: { x: 10, y: 10 }, text: "MARKER on one" });
    expect(mine[5]).toEqual({ ordinal: 5, kind: "stroke", color: "ink", width: "thin", geometry: { points: [[100, 100], [110, 110]] } });
    expect((ok(await open()).canvas as { annotations: Annotation[] }).annotations).toEqual(mine);
    for (const body of [(await portal()).body, (await open()).body]) {
      for (const kept of ["MARKER note", "MARKER to the note", "MARKER on the note"]) expect(body).not.toContain(kept);
    }
  });

  it("drops what lies over a card hidden since, with its arrow's words, and counts places anew", async () => {
    const { one } = await board();
    ok(await publish(), 201);
    const open = await guest();
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, one.versionId));
    for (const annotations of [await layer(), (ok(await open()).canvas as { annotations: Annotation[] }).annotations]) {
      expect(texts(annotations)).toEqual(["MARKER clear", "MARKER on two"]);
      expect(annotations.map((one) => one.ordinal)).toEqual([0, 1]);
    }
  });

  it("still drops it when the card's own row has gone with what it showed", async () => {
    await board();
    const { id } = ok(await publish(), 201).publication as { id: string };
    // As the cascade from a purged video would: the app role removes no publication row itself.
    await ownerPool().query("DELETE FROM canvas_publication_items WHERE publication_id = $1 AND ordinal = 0", [id]);
    expect(texts(await layer())).toEqual(["MARKER clear", "MARKER on two"]);
  });

  it("names an arrow's ends by the reader's places", async () => {
    await clear();
    const [first, second, third] = [await world(), await world(), await world()];
    await video(first.deliverableId, 0);
    const b = await video(second.deliverableId, 1000);
    const c = await video(third.deliverableId, 2000);
    await arrow(b.id, c.id, { label: "then" });
    ok(await publish(), 201);
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, first.versionId));
    expect(await layer()).toEqual([{ ordinal: 0, kind: "edge_label", color: "neutral", geometry: { from: 0, to: 1 }, text: "then" }]);
  });

  it("is for whoever may publish, as before", async () => {
    await board();
    for (const who of ["editor", "writer", "client"] as const) expect([403, 404], who).toContain((await publish({ includeAnnotations: true }, who)).statusCode);
    expect((await publish({ includeAnnotations: "yes" })).statusCode).toBe(400);
  });

  it("holds the drawings as they were when it was published, in either order with a change", async () => {
    for (const changeLeads of [true, false]) {
      await clear();
      const { deliverableId } = await world();
      await video(deliverableId, 0);
      const [text] = await draw(word("before", 2000, 2000));
      const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT));
      const change = () => as("editor", "PATCH", `${at}/canvas/shapes`, { shapes: [{ id: text!.id, expectedRowVersion: 0, geometry: { x: 2000, y: 2000, text: "after" } }] });
      const publication = () => publish();
      const results = await inOrder({ table: "canvases", id: canvas!.id }, changeLeads ? change : publication, changeLeads ? publication : change);
      expect(results.map((answer) => answer.statusCode)).toEqual(changeLeads ? [200, 201] : [201, 200]);
      expect(texts(await layer())).toEqual([changeLeads ? "after" : "before"]);
    }
  });
});

describe("a section round something the reader is not shown", () => {
  const section = (over: object = {}) => card({ kind: "section", title: "MARKER roadmap", x: 0, y: 0, width: 1000, height: 800, ...over });

  it("goes with all that lies in it, a note of the team's among it, in the preview and in the publication", async () => {
    await clear();
    const { deliverableId } = await world();
    await video(deliverableId, 100, 100);
    await section();
    await card({ kind: "note", noteText: "team only", x: 600, y: 500 });
    await draw(word("Internal Q3", 100, 600), word("outside", 3000, 3000));
    const seen = await preview();
    expect(texts(seen.annotations)).toEqual(["outside"]);
    expect(seen.annotationsLeftOut).toBe(2);
    ok(await publish(), 201);
    expect(texts(await layer())).toEqual(["outside"]);
  });

  it.each(["hidden", "purged"])("goes on a read with its caption once the video in it is %s", async (how) => {
    await clear();
    const [one, two] = [await world(), await world()];
    await video(one.deliverableId, 100, 100);
    await video(two.deliverableId, 3000, 100);
    await section();
    await draw(word("Internal Q3", 100, 600), word("outside", 3000, 3000));
    const { id } = ok(await publish(), 201).publication as { id: string };
    const open = await guest();
    expect(texts(await layer())).toEqual(["Internal Q3", "MARKER roadmap", "outside"]);
    if (how === "hidden") await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, one.versionId));
    else await ownerPool().query("DELETE FROM canvas_publication_items WHERE publication_id = $1 AND ordinal = 0", [id]);
    expect(texts(await layer())).toEqual(["outside"]);
    expect(texts((ok(await open()).canvas as { annotations: Annotation[] }).annotations)).toEqual(["outside"]);
  });
});

describe("two arrows the same way between two cards", () => {
  it("publish the newer one, as the board draws it on top, and count what the older one said", async () => {
    await clear();
    const [one, two] = [await world(), await world()];
    const a = await video(one.deliverableId, 0);
    const b = await video(two.deliverableId, 1000);
    const [canvas] = await handle.db.select().from(canvases).where(eq(canvases.projectId, PROJECT));
    const edge = (id: string, minutesAgo: number, extra: object) =>
      handle.db.insert(canvasEdges).values({ id, workspaceId: "a", canvasId: canvas!.id, fromItemId: a.id, toItemId: b.id, createdAt: new Date(Date.now() - minutesAgo * 60_000), ...extra });
    // The older has the higher id, and the newest says nothing of its own.
    await edge("ffffffff-ffff-4fff-8fff-ffffffffffff", 3, { label: "old words" });
    await edge("00000000-0000-4000-8000-000000000001", 2, { label: "new words" });
    const seen = await preview();
    expect(texts(seen.annotations)).toEqual(["new words"]);
    expect(seen.annotationsLeftOut).toBe(1);
    ok(await publish(), 201);
    expect(texts(await layer())).toEqual(["new words"]);
    await edge("11111111-1111-4111-8111-111111111111", 1, {});
    const after = await preview();
    expect(after.annotations).toEqual([]);
    expect(after.annotationsLeftOut).toBe(2);
  });
});
