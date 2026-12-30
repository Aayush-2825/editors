/** Migration 0034 (OV-API): what the database alone refuses of drawings, sections and tones. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "../src/test-databases.js";

let database: TestDatabase;
const ids = { canvas: randomUUID(), publication: randomUUID() };
const run = (text: string, values: unknown[] = []) => database.migrator.pool.query(text, values);
const insert = (table: string, row: Record<string, unknown>) => {
  const names = Object.keys(row);
  return run(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map((_, at) => `$${at + 1}`).join(", ")})`, Object.values(row));
};
const shape = (over: Record<string, unknown> = {}) =>
  insert("canvas_shapes", { id: randomUUID(), workspace_id: "w", canvas_id: ids.canvas, kind: "line", color: "ink", stroke_width: "thin", geometry: JSON.stringify({ from: [0, 0], to: [1, 1] }), z: 0, ...over });
const item = (over: Record<string, unknown> = {}) =>
  insert("canvas_items", { id: randomUUID(), workspace_id: "w", project_id: "p", canvas_id: ids.canvas, kind: "section", x: 0, y: 0, width: 200, height: 100, stack_key: "a0", title: "S", ...over });
let ordinal = 0;
const published = (over: Record<string, unknown> = {}) =>
  insert("canvas_publication_shapes", { workspace_id: "w", publication_id: ids.publication, ordinal: ordinal++, kind: "line", color: "ink", stroke_width: "thin", geometry: "{}", touches: [], ...over });
const points = (count: number) => JSON.stringify({ points: Array.from({ length: count }, () => [0, 0]) });
const annotation = (elements: unknown) =>
  insert("video_annotations", { id: randomUUID(), workspace_id: "w", version_id: "v", elements: JSON.stringify(elements) });

beforeAll(async () => {
  database = await createTestDatabase("canvas_creative");
  await run("INSERT INTO users (id, name, email) VALUES ('u', 'U', 'u@example.test')");
  await run("INSERT INTO workspaces (id, name, slug) VALUES ('w', 'W', 'w')");
  await run("INSERT INTO projects (id, workspace_id, name) VALUES ('p', 'w', 'P')");
  await run("INSERT INTO deliverables (id, workspace_id, project_id, name) VALUES ('d', 'w', 'p', 'D')");
  await run("INSERT INTO versions (id, workspace_id, deliverable_id, version_number, original_key, uploaded_by) VALUES ('v', 'w', 'd', 1, 'k', 'u')");
  await insert("canvases", { id: ids.canvas, workspace_id: "w", project_id: "p" });
  await insert("canvas_publications", { id: ids.publication, workspace_id: "w", project_id: "p", canvas_id: ids.canvas, number: 1, published_by_id: "u" });
}, 90_000);
afterAll(async () => {
  await database?.drop();
});

describe("canvas_shapes", () => {
  it.each([
    ["a kind that is not a drawing", { kind: "image" }, "canvas_shapes_kind_check"],
    ["a colour that is no token", { color: "#ff0000" }, "canvas_shapes_color_check"],
    ["a width that is a number", { stroke_width: "3" }, "canvas_shapes_width_check"],
    ["geometry that is no object", { geometry: "[]" }, "canvas_shapes_geometry_check"],
    ["geometry over 64 KB", { geometry: JSON.stringify({ a: "x".repeat(65_536) }) }, "canvas_shapes_geometry_check"],
    ["a stroke of one point", { kind: "stroke", geometry: points(1) }, "canvas_shapes_points_check"],
    ["a stroke of 2,001 points", { kind: "stroke", geometry: points(2001) }, "canvas_shapes_points_check"],
    ["a stroke with no points", { kind: "stroke", geometry: "{}" }, "canvas_shapes_points_check"],
    ["a text with no words", { kind: "text", geometry: "{}" }, "canvas_shapes_text_check"],
    ["a text of 501 characters", { kind: "text", geometry: JSON.stringify({ text: "x".repeat(501) }) }, "canvas_shapes_text_check"],
    ["an id that is no uuid", { id: "one" }, "canvas_shapes_id_uuid_check"],
  ])("refuses %s", async (_name, over, constraint) => {
    await expect(shape(over)).rejects.toMatchObject({ constraint });
  });

  it("takes a stroke of 2,000 points", async () => {
    await expect(shape({ kind: "stroke", geometry: points(2000) })).resolves.toBeDefined();
  });
});

describe("sections and edge tones", () => {
  it("takes a section of 20,000 and holds other cards to 4,000", async () => {
    await expect(item({ width: 20_000, height: 20_000 })).resolves.toBeDefined();
    await expect(item({ width: 20_001 })).rejects.toMatchObject({ constraint: "canvas_items_size_check" });
    await expect(item({ kind: "note", title: null, note_text: "n", width: 4001 })).rejects.toMatchObject({ constraint: "canvas_items_size_check" });
  });

  it.each([
    ["a section with no title", { title: null }, "canvas_items_kind_check"],
    ["a section with a note", { note_text: "n" }, "canvas_items_kind_check"],
    ["a section pointing at a video", { deliverable_id: "d" }, "canvas_items_kind_check"],
    ["a note with a title", { kind: "note", note_text: "n" }, "canvas_items_kind_check"],
    ["a title too long", { title: "x".repeat(121) }, "canvas_items_title_check"],
    ["an empty title", { title: "" }, "canvas_items_title_check"],
  ])("refuses %s", async (_name, over, constraint) => {
    await expect(item(over)).rejects.toMatchObject({ constraint });
  });

  it("refuses an arrow tone that is no token", async () => {
    const ends = [randomUUID(), randomUUID()];
    for (const id of ends) await item({ id });
    await expect(insert("canvas_edges", { id: randomUUID(), workspace_id: "w", canvas_id: ids.canvas, from_item_id: ends[0], to_item_id: ends[1], tone: "red" })).rejects.toMatchObject({ constraint: "canvas_edges_tone_check" });
  });
});

describe("canvas_publication_shapes", () => {
  it.each([
    ["a drawing with a card's tone", { color: "one" }, "canvas_publication_shapes_style_check"],
    ["a drawing with no width", { stroke_width: null }, "canvas_publication_shapes_style_check"],
    ["a section with a drawing's colour", { kind: "section", stroke_width: null, text: "S" }, "canvas_publication_shapes_style_check"],
    ["a section with no title", { kind: "section", color: "one", stroke_width: null }, "canvas_publication_shapes_text_check"],
    ["words on a line", { text: "hidden" }, "canvas_publication_shapes_text_check"],
    ["a kind it does not know", { kind: "note" }, "canvas_publication_shapes_kind_check"],
  ])("refuses %s", async (_name, over, constraint) => {
    await expect(published(over)).rejects.toMatchObject({ constraint });
  });

  it("takes an arrow's tone with no words, and is never rewritten by the runtime role", async () => {
    await expect(published({ kind: "edge_label", color: "two", stroke_width: null, geometry: JSON.stringify({ from: 0, to: 1 }) })).resolves.toBeDefined();
    for (const statement of ["UPDATE canvas_publication_shapes SET color = 'one'", "DELETE FROM canvas_publication_shapes"]) {
      await expect(database.runtime.pool.query(statement)).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("video_annotations and view preferences", () => {
  it("holds a frame's drawings to 200 and to 256 KB", async () => {
    await expect(annotation(Array.from({ length: 200 }, () => ({})))).resolves.toBeDefined();
    for (const elements of [Array.from({ length: 201 }, () => ({})), [{ a: "x".repeat(262_144) }], {}]) {
      await expect(annotation(elements)).rejects.toMatchObject({ constraint: "video_annotations_elements_check" });
    }
  });

  it("keeps a preference for scripts", async () => {
    await expect(insert("user_view_preferences", { workspace_id: "w", user_id: "u", scope: "scripts", prefs: "{}" })).resolves.toBeDefined();
  });
});
