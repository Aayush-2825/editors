/**
 * Drawings (OV-API-SPEC §1): one strict schema in two coordinate spaces. `board` is world
 * pixels of a canvas; `frame` is a fraction of a video's picture. An unknown key is refused,
 * not dropped: what is stored is what a client can be shown.
 */
import { z } from "zod";
import { CANVAS_COORDINATE_MAX } from "./canvas-limits.js";
import { text } from "./input.js";

export const DRAWING_KINDS = ["stroke", "line", "arrow", "rect", "ellipse", "text"] as const;
export type DrawingKind = (typeof DRAWING_KINDS)[number];
/** Names that map to design tokens, never colour values. */
export const DRAWING_COLORS = ["ink", "urgent", "attention", "success", "info", "progress"] as const;
export type DrawingColor = (typeof DRAWING_COLORS)[number];
export const DRAWING_WIDTHS = ["thin", "regular", "thick"] as const;
export type DrawingWidth = (typeof DRAWING_WIDTHS)[number];
export const DRAWING_POINTS_MAX = 2000;
export const DRAWING_TEXT_MAX = 500;
/** Drawings one comment may carry on a frame. */
export const FRAME_DRAWING_ELEMENTS_MAX = 200;
export const FRAME_COORDINATE_MIN = -0.05;
export const FRAME_COORDINATE_MAX = 1.05;
/** Held by a `CHECK` on the column each is stored in, and asked before writing with `jsonbTextBytes`. */
export const CANVAS_SHAPE_GEOMETRY_BYTES = 64 * 1024;
export const FRAME_DRAWING_BYTES = 256 * 1024;

export type DrawingSpace = "board" | "frame";
/** Coordinates are kept to this many decimals, so that the longest stroke fits its column. */
const DECIMALS: Record<DrawingSpace, number> = { board: 2, frame: 5 };
const BOUNDS: Record<DrawingSpace, { min: number; max: number; span: number }> = {
  board: { min: -CANVAS_COORDINATE_MAX, max: CANVAS_COORDINATE_MAX, span: CANVAS_COORDINATE_MAX },
  frame: { min: FRAME_COORDINATE_MIN, max: FRAME_COORDINATE_MAX, span: FRAME_COORDINATE_MAX - FRAME_COORDINATE_MIN },
};

/** Half a surrogate pair is no character, and `jsonb` refuses it. */
const drawnText = text(DRAWING_TEXT_MAX).refine((value) => !/\p{Surrogate}/u.test(value), "Text holds half a character.");

function shapesOf<Extra extends z.ZodRawShape>(space: DrawingSpace, extra: Extra) {
  const { min, max, span } = BOUNDS[space];
  const scale = 10 ** DECIMALS[space];
  // `|| 0` so that a rounded -0 is stored as 0.
  const round = (value: number) => Math.round(value * scale) / scale || 0;
  const coordinate = z.number().finite().min(min).max(max).transform(round);
  const extent = z.number().finite().max(span).transform(round).refine((value) => value > 0, "A shape has a size.");
  const point = z.tuple([coordinate, coordinate]);
  const base = { ...extra, color: z.enum(DRAWING_COLORS), width: z.enum(DRAWING_WIDTHS) };
  return z.discriminatedUnion("kind", [
    z.strictObject({ ...base, kind: z.literal("stroke"), points: z.array(point).min(2).max(DRAWING_POINTS_MAX) }),
    z.strictObject({ ...base, kind: z.literal("line"), from: point, to: point }),
    z.strictObject({ ...base, kind: z.literal("arrow"), from: point, to: point }),
    z.strictObject({ ...base, kind: z.literal("rect"), x: coordinate, y: coordinate, w: extent, h: extent }),
    z.strictObject({ ...base, kind: z.literal("ellipse"), x: coordinate, y: coordinate, w: extent, h: extent }),
    z.strictObject({ ...base, kind: z.literal("text"), x: coordinate, y: coordinate, text: drawnText }),
  ]);
}

const SCHEMAS = { board: shapesOf("board", {}), frame: shapesOf("frame", {}) };
export const drawingShapeSchema = (space: DrawingSpace) => SCHEMAS[space];
export type DrawingShape = z.output<ReturnType<typeof drawingShapeSchema>>;

/** A shape without what every shape has: the fields of its kind. */
export type DrawingGeometry = DrawingShape extends infer Shape ? (Shape extends DrawingShape ? Omit<Shape, "kind" | "color" | "width"> : never) : never;

/** A shape to be put on a board; the maker may propose its id, so that adding it again adds nothing. */
export const newBoardShapeSchema = shapesOf("board", { id: z.uuid().optional() });

/** The drawing of one comment on one frame. */
export const frameDrawingSchema = z.array(drawingShapeSchema("frame")).min(1).max(FRAME_DRAWING_ELEMENTS_MAX);

/** This package has neither Node's types nor the browser's, so it counts them itself. */
function utf8Bytes(value: string): number {
  let total = 0;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    total += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return total;
}

/**
 * The size of `value::text` for a `jsonb` column, in bytes: Postgres writes a space after
 * every `:` and `,`, which `JSON.stringify` does not.
 */
export function jsonbTextBytes(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((total, item) => total + jsonbTextBytes(item), 2 + Math.max(0, value.length - 1) * 2);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    return entries.reduce((total, [key, item]) => total + jsonbTextBytes(key) + 2 + jsonbTextBytes(item), 2 + Math.max(0, entries.length - 1) * 2);
  }
  return utf8Bytes(JSON.stringify(value));
}
