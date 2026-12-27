/** Migration P5-A canvas: what the database alone refuses, and what it clears. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const ids = { canvas: randomUUID(), other: randomUUID(), note: randomUUID(), card: randomUUID(), publication: randomUUID() };
const run = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);
const insert = (table: string, row: Record<string, unknown>) => {
  const names = Object.keys(row);
  return run(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_, at) => `$${at + 1}`).join(", ")})`, Object.values(row));
};
const item = (over: Record<string, unknown> = {}) =>
  insert("canvas_items", { id: randomUUID(), workspace_id: "w", project_id: "p", canvas_id: ids.canvas, kind: "note", x: 0, y: 0, width: 200, height: 100, stack_key: "a0", note_text: "n", ...over });
const comment = (over: Record<string, unknown>) =>
  insert("comments", { id: randomUUID(), workspace_id: "w", author_user_id: "u", body: "{}", plain_text: "t", audience: "internal", ...over });

beforeAll(async () => {
  database = await createTestDatabase("canvas");
  await run("INSERT INTO users (id, name, email) VALUES ('u', 'U', 'u@example.test')");
  await run("INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'w')");
  await run("INSERT INTO projects (id, workspace_id, name) VALUES ('p', 'w', 'P'), ('q', 'w', 'Q')");
  await run("INSERT INTO deliverables (id, workspace_id, project_id, name) VALUES ('d', 'w', 'p', 'D'), ('e', 'w', 'q', 'E')");
  await insert("canvases", { id: ids.canvas, workspace_id: "w", project_id: "p" });
  await insert("canvases", { id: ids.other, workspace_id: "w", project_id: "q" });
  await item({ id: ids.note });
  await item({ id: ids.card, kind: "deliverable", deliverable_id: "d", note_text: null });
  await insert("canvas_publications", { id: ids.publication, workspace_id: "w", project_id: "p", canvas_id: ids.canvas, number: 1, published_by_id: "u" });
}, 90_000);
afterAll(async () => {
  await database?.drop();
});

describe("canvas tables", () => {
  it.each([
    ["an item of another project", { kind: "deliverable", deliverable_id: "e", note_text: null }, "canvas_items_ws_deliverable_fk"],
    ["two references in one row", { kind: "deliverable", deliverable_id: "d" }, "canvas_items_kind_check"],
    ["a note with a reference", { deliverable_id: "d" }, "canvas_items_kind_check"],
    ["a card with no reference", { kind: "task", note_text: null }, "canvas_items_kind_check"],
    ["a position that is no number", { x: "NaN" }, "canvas_items_place_check"],
    ["a position out of range", { y: 1_000_001 }, "canvas_items_place_check"],
    ["a card too small to hit", { width: 39 }, "canvas_items_size_check"],
    ["a note too long", { note_text: "x".repeat(4001) }, "canvas_items_note_check"],
    ["a colour for a tone", { tone: "#ff0000" }, "canvas_items_tone_check"],
  ])("refuses %s", async (_name, over, constraint) => {
    await expect(item(over)).rejects.toMatchObject({ constraint });
  });

  it("refuses an arrow to itself and one to another board", async () => {
    const edge = (from: string, to: string, canvasId = ids.canvas) => insert("canvas_edges", { id: randomUUID(), workspace_id: "w", canvas_id: canvasId, from_item_id: from, to_item_id: to });
    await expect(edge(ids.note, ids.note)).rejects.toMatchObject({ constraint: "canvas_edges_ends_check" });
    await expect(edge(ids.note, ids.card, ids.other)).rejects.toThrow(/canvas_edges_ws_(from|to)_fk/);
  });

  it("refuses a client comment on the live board, and a reply across subjects", async () => {
    await expect(comment({ canvas_id: ids.canvas, audience: "client" })).rejects.toMatchObject({ constraint: "comments_client_subject_check" });
    await expect(comment({ canvas_item_id: ids.note })).rejects.toMatchObject({ constraint: "comments_subject_check" });
    await expect(comment({ canvas_id: ids.canvas, pin_x: 0.5 })).rejects.toMatchObject({ constraint: "comments_subject_check" });
    const parent = randomUUID();
    await comment({ id: parent, canvas_id: ids.canvas });
    await expect(comment({ canvas_id: ids.other, parent_id: parent })).rejects.toMatchObject({ constraint: "comments_ws_canvas_parent_fk" });
  });

  it.each([
    ["off its card", { pin_x: 1.5, pin_y: 0.5, pin_space: "item" }, "comments_pin_range_check"],
    ["before its card", { pin_x: 0.5, pin_y: -0.1, pin_space: "item" }, "comments_pin_range_check"],
    ["off the board", { pin_x: 1_000_001, pin_y: 0, pin_space: "board" }, "comments_pin_range_check"],
    ["that is no number", { pin_x: "NaN", pin_y: 0, pin_space: "board" }, "comments_pin_range_check"],
    ["on a card numbered below zero", { canvas_publication_id: ids.publication, canvas_ordinal: -1 }, "comments_canvas_ordinal_check"],
  ])("refuses a pin %s", async (_name, over, constraint) => {
    await expect(comment({ canvas_id: ids.canvas, ...over })).rejects.toMatchObject({ constraint });
  });

  it("keeps a comment, unpinned, when its card goes", async () => {
    const card = randomUUID();
    const id = randomUUID();
    await item({ id: card });
    await comment({ id, canvas_id: ids.canvas, canvas_item_id: card, pin_x: 0.5, pin_y: 0.5, pin_space: "item" });
    await run("DELETE FROM canvas_items WHERE id = $1", [card]);
    const { rows } = await run("SELECT canvas_item_id, pin_space FROM comments WHERE id = $1", [id]);
    expect(rows).toEqual([{ canvas_item_id: null, pin_space: "item" }]);
  });

  it("publishes only what a client could be shown, and never rewrites it", async () => {
    const row = { workspace_id: "w", publication_id: ids.publication, x: 0, y: 0, width: 200, height: 100 };
    // Nothing that is the team's alone has a kind a publication can name.
    for (const kind of ["note", "task", "raw_file", "project_file", "person"]) {
      await expect(insert("canvas_publication_items", { ...row, ordinal: 0, kind }), kind).rejects.toMatchObject({ constraint: "canvas_publication_items_kind_check" });
    }
    for (const statement of [
      "UPDATE canvas_publication_items SET x = 1",
      "DELETE FROM canvas_publication_items",
      "UPDATE canvas_publication_edges SET style = 'line'",
      "DELETE FROM canvas_publication_edges",
    ]) {
      await expect(database.runtime.pool.query(statement), statement).rejects.toThrow(/permission denied/);
    }
  });

  it("goes with its project", async () => {
    await run("DELETE FROM projects WHERE id = 'p'");
    for (const table of ["canvas_items", "canvas_publications"]) expect((await run(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
  });
});
