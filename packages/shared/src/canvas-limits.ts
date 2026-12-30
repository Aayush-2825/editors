/** CANVAS-MODE-PLAN §2 and §4. Each number has a matching `CHECK` or is judged under the canvas lock. */
export const CANVAS_ITEM_LIMIT = 2000;
export const CANVAS_EDGE_LIMIT = 4000;
export const CANVAS_PUBLICATION_LIMIT = 200;
export const CANVAS_COORDINATE_MAX = 1_000_000;
export const CANVAS_SIZE_MIN = 40;
export const CANVAS_SIZE_MAX = 4000;
export const CANVAS_NOTE_LENGTH = 4000;
export const CANVAS_EDGE_LABEL_LENGTH = 120;
/** A section holds other cards by where they are, so it is drawn far larger than one. */
export const CANVAS_SECTION_SIZE_MAX = 20_000;
export const CANVAS_SECTION_TITLE_LENGTH = 120;
/** Live drawings of one board, and its rows with the deleted ones kept for undo. */
export const CANVAS_SHAPE_LIMIT = 5000;
export const CANVAS_SHAPE_ROW_LIMIT = 10_000;
export const CANVAS_ITEM_KINDS = ["deliverable", "project_file", "storyboard_frame", "script", "script_block", "task", "comment", "section", "note"] as const;
export type CanvasItemKind = (typeof CANVAS_ITEM_KINDS)[number];
/** The kinds a client may ever be shown, each with a version they can see. */
export const CANVAS_PUBLISHED_KINDS = ["deliverable", "storyboard_frame", "script_block"] as const;
export type CanvasPublishedKind = (typeof CANVAS_PUBLISHED_KINDS)[number];
/** Names that map to design tokens, never colour values. */
export const CANVAS_TONES = ["neutral", "one", "two", "three"] as const;
export type CanvasTone = (typeof CANVAS_TONES)[number];
export const CANVAS_EDGE_STYLES = ["line", "arrow"] as const;
export type CanvasEdgeStyle = (typeof CANVAS_EDGE_STYLES)[number];
/** `item`: 0..1 of the named card. `board`: board units. */
export const CANVAS_PIN_SPACES = ["board", "item"] as const;
export type CanvasPinSpace = (typeof CANVAS_PIN_SPACES)[number];
/** How far a drawing may be put from the rest, leaving the column room for those added above it. */
export const CANVAS_SHAPE_Z_MAX = 1_000_000_000;
