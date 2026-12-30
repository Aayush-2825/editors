/**
 * The annotation layer of a publication (OV-API-SPEC §6): drawings, sections and the words and
 * colour of arrows. Nothing of it goes out over a card that does not: a note, a task or a video
 * the client may not see would otherwise be circled or captioned for them.
 */
import type { CanvasExternalAnnotation, CanvasPublicationShapeKind, DrawingColor, DrawingWidth, CanvasTone } from "@repo/shared";

/**
 * A text has a place and no size. These are generous for one character and one line, so that a
 * caption beside a hidden card counts as lying over it.
 */
const TEXT_CHARACTER = 16;
const TEXT_LINE = 32;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
type Card = { readonly id: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number };

const boxOf = ({ x, y, width, height }: Omit<Card, "id">): Box => ({ left: x, top: y, right: x + width, bottom: y + height });
/** Sharing an edge counts. */
const meets = (a: Box, b: Box) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;

type Geometry = Record<string, unknown>;
type Point = [number, number];

/** A drawing's box, and its geometry moved by the origin of the publication. */
function placed(kind: string, geometry: Geometry, left: number, top: number): { box: Box; moved: Geometry; text: string | null } {
  const move = ([x, y]: Point): Point => [x - left, y - top];
  const around = (points: readonly Point[]): Box => ({
    left: Math.min(...points.map(([x]) => x)),
    top: Math.min(...points.map(([, y]) => y)),
    right: Math.max(...points.map(([x]) => x)),
    bottom: Math.max(...points.map(([, y]) => y)),
  });
  if (kind === "stroke") {
    const points = geometry.points as Point[];
    return { box: around(points), moved: { points: points.map(move) }, text: null };
  }
  if (kind === "line" || kind === "arrow") {
    const { from, to } = geometry as { from: Point; to: Point };
    return { box: around([from, to]), moved: { from: move(from), to: move(to) }, text: null };
  }
  const { x, y } = geometry as { x: number; y: number };
  if (kind === "text") {
    const text = geometry.text as string;
    const lines = text.split("\n");
    const width = Math.max(...lines.map((line) => line.length)) * TEXT_CHARACTER;
    return { box: boxOf({ x, y, width, height: lines.length * TEXT_LINE }), moved: { x: x - left, y: y - top }, text };
  }
  const { w, h } = geometry as { w: number; h: number };
  return { box: boxOf({ x, y, width: w, height: h }), moved: { x: x - left, y: y - top, w, h }, text: null };
}

export interface AnnotationRow {
  readonly ordinal: number;
  readonly kind: CanvasPublicationShapeKind;
  readonly color: DrawingColor | CanvasTone;
  readonly strokeWidth: DrawingWidth | null;
  readonly geometry: Geometry;
  readonly text: string | null;
  /** The publication's ordinals of the cards it lies over. */
  readonly touches: number[];
}

export interface AnnotationSources {
  /** The cards that go out, in the order of their ordinals. */
  readonly kept: readonly Card[];
  /** The cards of the board that do not. */
  readonly dropped: readonly Card[];
  readonly origin: { readonly left: number; readonly top: number };
  /** Sections, lowest in the stack first. */
  readonly sections: readonly (Card & { readonly title: string | null; readonly tone: CanvasTone })[];
  /** The arrows that go out. */
  readonly edges: readonly { readonly fromOrdinal: number; readonly toOrdinal: number; readonly label: string | null; readonly tone: CanvasTone }[];
  /** Live drawings, lowest first. */
  readonly shapes: readonly { readonly kind: string; readonly color: DrawingColor; readonly strokeWidth: DrawingWidth; readonly geometry: object }[];
}

/** What of the layer goes out with these cards, and how many sections and drawings stay behind. */
export function annotationsOf({ kept, dropped, origin: { left, top }, sections, edges, shapes }: AnnotationSources): { rows: AnnotationRow[]; leftOut: number } {
  const hidden = dropped.map(boxOf);
  const shown = kept.map(boxOf);
  let leftOut = 0;
  const rows: Omit<AnnotationRow, "ordinal">[] = [];
  const add = (box: Box, row: Omit<AnnotationRow, "ordinal" | "touches">) => {
    if (hidden.some((card) => meets(box, card))) leftOut += 1;
    else rows.push({ ...row, touches: shown.flatMap((card, at) => (meets(box, card) ? [at] : [])) });
  };
  for (const { x, y, width, height, title, tone } of sections) {
    add(boxOf({ x, y, width, height }), { kind: "section", color: tone, strokeWidth: null, geometry: { x: x - left, y: y - top, w: width, h: height }, text: title });
  }
  for (const { fromOrdinal, toOrdinal, label, tone } of edges) {
    if (label === null && tone === "neutral") continue;
    rows.push({ kind: "edge_label", color: tone, strokeWidth: null, geometry: { from: fromOrdinal, to: toOrdinal }, text: label, touches: [fromOrdinal, toOrdinal] });
  }
  for (const { kind, color, strokeWidth, geometry } of shapes) {
    const { box, moved, text } = placed(kind, geometry as Geometry, left, top);
    add(box, { kind: kind as CanvasPublicationShapeKind, color, strokeWidth, geometry: moved, text });
  }
  return { rows: rows.map((row, ordinal) => ({ ...row, ordinal })), leftOut };
}

/**
 * The layer as outsiders read it now. `places` maps each card still shown from its ordinal in
 * the publication to the reader's: one that lies over any other is not shown.
 */
export function annotationWire(rows: readonly Omit<AnnotationRow, "ordinal">[], places: ReadonlyMap<number, number>): CanvasExternalAnnotation[] {
  return rows
    .filter((row) => row.touches.every((card) => places.has(card)))
    .map(({ kind, color, strokeWidth, geometry, text }, ordinal) => {
      const of = kind === "edge_label" ? { from: places.get(geometry.from as number)!, to: places.get(geometry.to as number)! } : geometry;
      return {
        ordinal,
        kind,
        color,
        ...(strokeWidth === null ? {} : { width: strokeWidth }),
        geometry: of,
        ...(kind === "text" || kind === "section" || kind === "edge_label" ? { text } : {}),
      } as CanvasExternalAnnotation;
    });
}
