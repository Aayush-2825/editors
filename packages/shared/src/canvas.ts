/** Requests and answers of the canvas routes (CANVAS-MODE-PLAN §10). Items hold ids and nothing of what they point at. */
import { z } from "zod";
import {
  CANVAS_COORDINATE_MAX,
  CANVAS_EDGE_LABEL_LENGTH,
  CANVAS_EDGE_STYLES,
  CANVAS_ITEM_KINDS,
  CANVAS_NOTE_LENGTH,
  CANVAS_PIN_SPACES,
  CANVAS_SECTION_SIZE_MAX,
  CANVAS_SECTION_TITLE_LENGTH,
  CANVAS_SHAPE_Z_MAX,
  CANVAS_SIZE_MAX,
  CANVAS_SIZE_MIN,
  CANVAS_TONES,
  type CanvasEdgeStyle,
  type CanvasItemKind,
  type CanvasTone,
} from "./canvas-limits.js";
import { DRAWING_COLORS, DRAWING_KINDS, DRAWING_WIDTHS, newBoardShapeSchema, type DrawingColor, type DrawingGeometry, type DrawingKind, type DrawingWidth } from "./drawing.js";
import { id, text } from "./input.js";
import { commentVisibilitySchema, createVideoCommentSchema } from "./videos.js";
import { SCRIPT_BLOCK_ID_LENGTH } from "./script-limits.js";

const coordinate = z.number().finite().min(-CANVAS_COORDINATE_MAX).max(CANVAS_COORDINATE_MAX);
const rowVersion = z.number().int().min(0);
const noteText = text(CANVAS_NOTE_LENGTH);
/** A section is drawn around cards, so it may be far larger than one. */
const boardSize = z.number().finite().min(CANVAS_SIZE_MIN).max(CANVAS_SECTION_SIZE_MAX);
const title = z.string().trim().min(1).max(CANVAS_SECTION_TITLE_LENGTH).refine((value) => !value.includes("\0"));

/** Which of `ref`'s fields each kind takes; `versionId` is a video's alone, `blockId` a script block's. */
const newItemSchema = z
  .strictObject({
    kind: z.enum(CANVAS_ITEM_KINDS),
    ref: z.strictObject({ id, versionId: id.optional(), blockId: id.max(SCRIPT_BLOCK_ID_LENGTH).optional() }).optional(),
    x: coordinate,
    y: coordinate,
    width: boardSize,
    height: boardSize,
    noteText: noteText.optional(),
    title: title.optional(),
    tone: z.enum(CANVAS_TONES).optional(),
  })
  .refine((item) => (item.kind === "note" || item.kind === "section") === (item.ref === undefined), { path: ["ref"], message: "Every card but a note and a section points at something." })
  .refine((item) => (item.kind === "section") === (item.title !== undefined), { path: ["title"], message: "A section has a title, and nothing else does." })
  .refine((item) => item.kind === "section" || (item.width <= CANVAS_SIZE_MAX && item.height <= CANVAS_SIZE_MAX), { path: ["width"], message: `A card is at most ${CANVAS_SIZE_MAX} across.` })
  .refine((item) => (item.kind === "note") === (item.noteText !== undefined), { path: ["noteText"], message: "Only a note has text." })
  .refine((item) => item.ref?.versionId === undefined || item.kind === "deliverable", { path: ["ref", "versionId"], message: "Only a video's card names a version." })
  .refine((item) => (item.kind === "script_block") === (item.ref?.blockId !== undefined), { path: ["ref", "blockId"], message: "A block card names one block." });

/** What a publication holds of the annotation layer (OV-API-SPEC §3): drawings, sections and arrows' words. */
export const CANVAS_PUBLICATION_SHAPE_KINDS = [...DRAWING_KINDS, "section", "edge_label"] as const;
export type CanvasPublicationShapeKind = (typeof CANVAS_PUBLICATION_SHAPE_KINDS)[number];

export const CANVAS_ADD_LIMIT = 100;
export const CANVAS_BATCH_LIMIT = 200;
/** A card's token is a SHA-256 in hex. */
export const CANVAS_CARD_TOKEN_LENGTH = 64;
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const addCanvasItemsSchema = z.strictObject({ items: z.array(newItemSchema).min(1).max(CANVAS_ADD_LIMIT) });
export const updateCanvasItemsSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id,
        expectedRowVersion: rowVersion,
        x: coordinate.optional(),
        y: coordinate.optional(),
        width: boardSize.optional(),
        height: boardSize.optional(),
        /** Stack it just under this card; `null` puts it on top. */
        before: id.nullable().optional(),
        noteText: noteText.optional(),
        title: title.optional(),
        tone: z.enum(CANVAS_TONES).optional(),
      }),
    )
    .min(1)
    .max(CANVAS_BATCH_LIMIT)
    .refine((items) => unique(items.map((item) => item.id)), "Each card once."),
});
export const removeCanvasItemsSchema = z.strictObject({ ids: z.array(id).min(1).max(CANVAS_BATCH_LIMIT).refine(unique, "Each card once.") });

const label = z.string().trim().max(CANVAS_EDGE_LABEL_LENGTH).refine((value) => !value.includes("\0")).nullable();
export const addCanvasEdgeSchema = z
  .strictObject({ fromItemId: id, toItemId: id, label: label.optional(), style: z.enum(CANVAS_EDGE_STYLES).optional(), tone: z.enum(CANVAS_TONES).optional() })
  .refine((edge) => edge.fromItemId !== edge.toItemId, { path: ["toItemId"], message: "An arrow joins two cards." });
export const updateCanvasEdgeSchema = z.strictObject({ expectedRowVersion: rowVersion, label: label.optional(), style: z.enum(CANVAS_EDGE_STYLES).optional(), tone: z.enum(CANVAS_TONES).optional() });
export const canvasRowVersionQuerySchema = z.strictObject({ expectedRowVersion: z.coerce.number().int().min(0) });

export const CANVAS_SHAPE_PAGE_SIZE = 1000;
export const listCanvasShapesQuerySchema = z.strictObject({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(CANVAS_SHAPE_PAGE_SIZE).default(CANVAS_SHAPE_PAGE_SIZE),
});
export const addCanvasShapesSchema = z.strictObject({
  shapes: z
    .array(newBoardShapeSchema)
    .min(1)
    .max(CANVAS_ADD_LIMIT)
    .refine((shapes) => unique(shapes.flatMap((shape) => (shape.id === undefined ? [] : [shape.id]))), "Each drawing once."),
});
/** `id` as the database holds it, so that one written in capitals is the same drawing. */
const shapeRef = { id: z.uuid().toLowerCase(), expectedRowVersion: rowVersion };
export const updateCanvasShapesSchema = z.strictObject({
  shapes: z
    .array(
      z.strictObject({
        ...shapeRef,
        /** The fields of the drawing's kind, judged against that kind once it is read. */
        geometry: z.record(z.string(), z.unknown()).optional(),
        color: z.enum(DRAWING_COLORS).optional(),
        width: z.enum(DRAWING_WIDTHS).optional(),
        z: z.number().int().min(-CANVAS_SHAPE_Z_MAX).max(CANVAS_SHAPE_Z_MAX).optional(),
      }),
    )
    .min(1)
    .max(CANVAS_BATCH_LIMIT)
    .refine((shapes) => unique(shapes.map((shape) => shape.id)), "Each drawing once."),
});
/** Which drawings to remove, or to bring back. */
export const pickCanvasShapesSchema = z.strictObject({
  shapes: z
    .array(z.strictObject(shapeRef))
    .min(1)
    .max(CANVAS_BATCH_LIMIT)
    .refine((shapes) => unique(shapes.map((shape) => shape.id)), "Each drawing once."),
});

const onItsCard = (at: number) => at >= 0 && at <= 1;
/** A pin on a card is a fraction of the card; one on the board is a place on it. */
const pin = z
  .strictObject({ x: coordinate, y: coordinate, space: z.enum(CANVAS_PIN_SPACES) })
  .refine(({ x, y, space }) => space !== "item" || (onItsCard(x) && onItsCard(y)), "A pin on a card lies within it.");
export const publishCanvasSchema = z.strictObject({
  /** Drawings, sections and arrows' words go out only when this is asked for. */
  includeAnnotations: z.boolean().default(false),
  /** "Tell the client": their contacts hear of it in the Inbox and by mail. */
  tellClient: z.boolean().optional(),
});
/** On the live board: the team's own. */
export const createCanvasCommentSchema = z.strictObject({
  body: createVideoCommentSchema.shape.body,
  parentId: createVideoCommentSchema.shape.parentId,
  itemId: id.nullable().optional(),
  pin: pin.nullable().optional(),
});
/** On a publication: a card is named by its number there, never by the board's id for it. */
export const createCanvasPublicationCommentSchema = z.strictObject({
  body: createVideoCommentSchema.shape.body,
  parentId: createVideoCommentSchema.shape.parentId,
  ordinal: z.number().int().min(0).nullable().optional(),
  /** A client sends with `ordinal` the `cardToken` of the card as they were shown it. */
  cardToken: z.string().length(CANVAS_CARD_TOKEN_LENGTH).optional(),
  pin: pin.nullable().optional(),
  visibility: commentVisibilitySchema.optional(),
});

export type AddCanvasItemsInput = z.infer<typeof addCanvasItemsSchema>;
export type NewCanvasItem = AddCanvasItemsInput["items"][number];
export type UpdateCanvasItemsInput = z.infer<typeof updateCanvasItemsSchema>;
export type AddCanvasEdgeInput = z.infer<typeof addCanvasEdgeSchema>;
export type UpdateCanvasEdgeInput = z.infer<typeof updateCanvasEdgeSchema>;
export type CanvasPinInput = z.infer<typeof pin>;
export type NewCanvasShape = z.output<typeof newBoardShapeSchema>;
export type UpdateCanvasShapesInput = z.output<typeof updateCanvasShapesSchema>;
export type PickCanvasShapesInput = z.output<typeof pickCanvasShapesSchema>;

/** A drawing on the live board, as the team reads it. `z` is its place among the drawings. */
export interface CanvasShapeWire {
  readonly id: string;
  readonly kind: DrawingKind;
  readonly color: DrawingColor;
  readonly width: DrawingWidth;
  readonly geometry: DrawingGeometry;
  readonly z: number;
  readonly rowVersion: number;
}

export interface CanvasItemWire {
  readonly id: string;
  readonly kind: CanvasItemKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly stackKey: string;
  readonly ref: { readonly id: string; readonly versionId?: string; readonly blockId?: string } | null;
  readonly noteText?: string;
  /** A section's name; no other card has one. */
  readonly title?: string;
  readonly tone: CanvasTone;
  readonly rowVersion: number;
}
export interface CanvasEdgeWire {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly label: string | null;
  readonly style: CanvasEdgeStyle;
  /** Left out when neutral. */
  readonly tone?: CanvasTone;
  readonly rowVersion: number;
}

/** A card of a publication as anyone outside is shown it. */
export type CanvasExternalView =
  | { readonly deliverableId: string; readonly versionId: string; readonly name: string; readonly versionNumber: number; readonly posterUrl: string | null }
  | { readonly versionId: string; readonly shotNumber: string | null; readonly caption: string | null; readonly imageUrl: string | null }
  | { readonly versionId: string; readonly type: string; readonly text: string };
export interface CanvasExternalItem {
  readonly ordinal: number;
  readonly kind: "deliverable" | "storyboard_frame" | "script_block";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly view: CanvasExternalView;
}
/** A card as the client portal is shown it, where notes are written: a note names one by its place and this token. */
export interface CanvasPortalItem extends CanvasExternalItem {
  readonly cardToken: string;
}
/**
 * One piece of a publication's annotation layer. Cards are named by their place among those the
 * reader is shown; there are no ids, authors or row versions.
 */
export type CanvasExternalAnnotation = { readonly ordinal: number; readonly color: string } & (
  | { readonly kind: "stroke"; readonly width: DrawingWidth; readonly geometry: { readonly points: readonly (readonly [number, number])[] } }
  | { readonly kind: "line" | "arrow"; readonly width: DrawingWidth; readonly geometry: { readonly from: readonly [number, number]; readonly to: readonly [number, number] } }
  | { readonly kind: "rect" | "ellipse"; readonly width: DrawingWidth; readonly geometry: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } }
  | { readonly kind: "text"; readonly width: DrawingWidth; readonly geometry: { readonly x: number; readonly y: number }; readonly text: string }
  | { readonly kind: "section"; readonly geometry: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }; readonly text: string }
  | { readonly kind: "edge_label"; readonly geometry: { readonly from: number; readonly to: number }; readonly text: string | null }
);
export interface CanvasExternalEdge {
  readonly from: number;
  readonly to: number;
  readonly style: CanvasEdgeStyle;
}

/** Redis pub/sub channel the API publishes a board's changes to, after they commit. */
export const CANVAS_EVENTS_CHANNEL = "codec:canvas-events";
/**
 * What a watcher of a board is told (CANVAS-MODE-PLAN §11): which cards to ask for again, and
 * which are gone. Ids only, so that reading what they hold stays with the routes; a key that is
 * not listed here is dropped.
 */
export const canvasChangeSchema = z.object({
  projectId: id,
  canvasId: id,
  itemIds: z.array(id).max(CANVAS_BATCH_LIMIT),
  removedIds: z.array(id).max(CANVAS_BATCH_LIMIT),
  shapeIds: z.array(id).max(CANVAS_BATCH_LIMIT).default([]),
  removedShapeIds: z.array(id).max(CANVAS_BATCH_LIMIT).default([]),
});
export const canvasChangeMessageSchema = canvasChangeSchema.extend({ workspaceId: id });
export type CanvasChange = z.infer<typeof canvasChangeSchema>;
export type CanvasChangeMessage = z.infer<typeof canvasChangeMessageSchema>;
