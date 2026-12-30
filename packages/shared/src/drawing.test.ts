import { describe, expect, it } from "vitest";
import { CANVAS_SHAPE_GEOMETRY_BYTES, drawingShapeSchema, frameDrawingSchema, jsonbTextBytes } from "./drawing.js";

const base = { color: "ink", width: "regular" } as const;
const board = drawingShapeSchema("board");
const frame = drawingShapeSchema("frame");
const stroke = (count: number, at = 0) => ({ ...base, kind: "stroke" as const, points: Array.from({ length: count }, () => [at, at]) });

const SHAPES = [
  stroke(2),
  { ...base, kind: "line", from: [0, 0], to: [1, 1] },
  { ...base, kind: "arrow", from: [0, 0], to: [1, 1] },
  { ...base, kind: "rect", x: 0, y: 0, w: 1, h: 1 },
  { ...base, kind: "ellipse", x: 0, y: 0, w: 1, h: 1 },
  { ...base, kind: "text", x: 0, y: 0, text: "Here" },
];

describe("drawing shapes", () => {
  it.each(SHAPES)("takes a $kind in both spaces", (shape) => {
    expect(board.safeParse(shape).success).toBe(true);
    expect(frame.safeParse(shape).success).toBe(true);
  });

  it.each(SHAPES)("refuses an unknown key on a $kind, and does not drop it", (shape) => {
    for (const schema of [board, frame]) expect(schema.safeParse({ ...shape, link: "https://example.test" }).success).toBe(false);
  });

  it("refuses a kind, a colour or a width that is not listed", () => {
    for (const change of [{ kind: "image" }, { color: "#ff0000" }, { width: 3 }]) {
      expect(board.safeParse({ ...SHAPES[1], ...change }).success).toBe(false);
    }
  });

  it("takes 2,000 points and refuses 2,001 and 1", () => {
    expect(board.safeParse(stroke(2000)).success).toBe(true);
    expect(board.safeParse(stroke(2001)).success).toBe(false);
    expect(board.safeParse(stroke(1)).success).toBe(false);
  });

  it("holds each space to its bounds", () => {
    const at = (x: number) => ({ ...base, kind: "text" as const, x, y: 0, text: "a" });
    expect([1_000_000, -1_000_000].map((x) => board.safeParse(at(x)).success)).toEqual([true, true]);
    expect([1_000_000.5, -1_000_001, Infinity, NaN].map((x) => board.safeParse(at(x)).success)).toEqual([false, false, false, false]);
    expect([-0.05, 1.05].map((x) => frame.safeParse(at(x)).success)).toEqual([true, true]);
    expect([-0.0501, 1.0501].map((x) => frame.safeParse(at(x)).success)).toEqual([false, false]);
  });

  it("refuses a box with no size, also one that rounds to none", () => {
    for (const w of [0, -1, 0.001]) expect(board.safeParse({ ...base, kind: "rect", x: 0, y: 0, w, h: 1 }).success).toBe(false);
  });

  it("takes 500 characters and refuses more, none, or a NUL", () => {
    const said = (text: string) => board.safeParse({ ...base, kind: "text", x: 0, y: 0, text }).success;
    expect([said("a".repeat(500)), said("a".repeat(501)), said("  "), said("a\0b")]).toEqual([true, false, false, false]);
  });

  it("keeps two decimals on a board and five on a frame, so the longest stroke fits its column", () => {
    const line = { ...base, kind: "line", from: [0.123456789, -0.001], to: [1, 1] };
    expect(board.parse(line)).toMatchObject({ from: [0.12, 0] });
    expect(frame.parse(line)).toMatchObject({ from: [0.12346, -0.001] });
    const { points } = board.parse(stroke(2000, -999_999.987654321)) as { points: unknown };
    expect(jsonbTextBytes({ points })).toBeLessThanOrEqual(CANVAS_SHAPE_GEOMETRY_BYTES);
  });

  it("takes 1 to 200 drawings on a frame", () => {
    expect([0, 1, 200, 201].map((count) => frameDrawingSchema.safeParse(Array.from({ length: count }, () => SHAPES[1])).success)).toEqual([false, true, true, false]);
  });

  it("counts jsonb text with the spaces Postgres writes", () => {
    expect(jsonbTextBytes([{ a: [1, 2], b: "é" }])).toBe('[{"a": [1, 2], "b": "e"}]'.length + 1);
  });
});
