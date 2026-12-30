/**
 * The annotation layer of a publication (OV-API-SPEC §6): drawings, sections and the words and
 * colour of arrows. Nothing of it goes out over a card that does not: a note, a task or a video
 * the client may not see would otherwise be circled or captioned for them. A section that stays
 * behind for that takes with it whatever meets it, as its title and contents speak of one thing.
 */
import type { CanvasExternalAnnotation, CanvasPublicationShapeKind, DrawingColor, DrawingWidth, CanvasTone } from "@repo/shared";

/**
 * A text's `x`, `y` is the top left corner of its first line: the renderer (OV2) must draw it
 * from there. Its size is not stored, so these are generous for one character and one line, and
 * a line is added above and below and a character at each side, for glyphs that reach past them
 * and for a caption that sits close beside a hidden card.
 */
const TEXT_CHARACTER = 16;
const TEXT_LINE = 32;
/** How far a drawn line may reach past its points, by its width. */
const HALF_STROKE: Record<DrawingWidth, number> = { thin: 2, regular: 4, thick: 8 };

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
type Card = { readonly id: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** Never inside out, whichever way the size runs. */
const boxOf = ({ x, y, width, height }: Omit<Card, "id">): Box => ({ left: Math.min(x, x + width), top: Math.min(y, y + height), right: Math.max(x, x + width), bottom: Math.max(y, y + height) });
const grown = ({ left, top, right, bottom }: Box, x: number, y = x): Box => ({ left: left - x, top: top - y, right: right + x, bottom: bottom + y });
/** Sharing an edge counts. */
const meets = (a: Box, b: Box) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;

type Geometry = Record<string, unknown>;
type Point = [number, number];

const around = (points: readonly Point[]): Box => ({
  left: Math.min(...points.map(([x]) => x)),
  top: Math.min(...points.map(([, y]) => y)),
  right: Math.max(...points.map(([x]) => x)),
  bottom: Math.max(...points.map(([, y]) => y)),
});

/** What a section or a drawing covers. A drawing's text is in `text`, a section's title is not measured. */
function covered(kind: string, geometry: Geometry, text: string | null, width: DrawingWidth | null): Box {
  const reach = width === null ? 0 : HALF_STROKE[width];
  if (kind === "stroke") return grown(around(geometry.points as Point[]), reach);
  if (kind === "line" || kind === "arrow") return grown(around([geometry.from as Point, geometry.to as Point]), reach);
  const { x, y } = geometry as { x: number; y: number };
  if (kind === "text") {
    const lines = (text ?? "").split(/\r\n|\r|\n/);
    const across = Math.max(...lines.map((line) => line.length)) * TEXT_CHARACTER;
    return grown(boxOf({ x, y, width: across, height: lines.length * TEXT_LINE }), TEXT_CHARACTER, TEXT_LINE);
  }
  const { w, h } = geometry as { w: number; h: number };
  return grown(boxOf({ x, y, width: w, height: h }), reach);
}

/** A drawing's geometry moved by the origin of the publication, its words apart. */
function moved(kind: string, geometry: Geometry, left: number, top: number): { geometry: Geometry; text: string | null } {
  const move = ([x, y]: Point): Point => [x - left, y - top];
  if (kind === "stroke") return { geometry: { points: (geometry.points as Point[]).map(move) }, text: null };
  if (kind === "line" || kind === "arrow") return { geometry: { from: move(geometry.from as Point), to: move(geometry.to as Point) }, text: null };
  const { x, y, w, h, text } = geometry as { x: number; y: number; w?: number; h?: number; text?: string };
  return kind === "text" ? { geometry: { x: x - left, y: y - top }, text: text! } : { geometry: { x: x - left, y: y - top, w, h }, text: null };
}

/**
 * Adds to `gone` every piece that meets a hidden box, and the box of each section among them to
 * what is hidden, until a pass finds no more.
 */
function swallow<T>(pieces: readonly T[], gone: Set<T>, hidden: Box[], of: (piece: T) => { box: Box; section: boolean } | null): Set<T> {
  for (let before = -1; before < gone.size; ) {
    before = gone.size;
    for (const piece of pieces) {
      const found = gone.has(piece) ? null : of(piece);
      if (!found || !hidden.some((box) => meets(found.box, box))) continue;
      gone.add(piece);
      if (found.section) hidden.push(found.box);
    }
  }
  return gone;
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
  const shown = kept.map(boxOf);
  type Piece = { box: Box; section: boolean; row: Omit<AnnotationRow, "ordinal" | "touches"> };
  const rounds: Piece[] = sections.map(({ x, y, width, height, title, tone }) => ({
    box: boxOf({ x, y, width, height }),
    section: true,
    row: { kind: "section", color: tone, strokeWidth: null, geometry: { x: x - left, y: y - top, w: width, h: height }, text: title },
  }));
  const drawings: Piece[] = shapes.map(({ kind, color, strokeWidth, geometry }) => {
    const { geometry: placed, text } = moved(kind, geometry as Geometry, left, top);
    return { box: covered(kind, geometry as Geometry, text, strokeWidth), section: false, row: { kind: kind as CanvasPublicationShapeKind, color, strokeWidth, geometry: placed, text } };
  });
  const gone = swallow([...rounds, ...drawings], new Set<Piece>(), dropped.map(boxOf), (piece) => piece);
  const kind = (pieces: readonly Piece[]) =>
    pieces.filter((piece) => !gone.has(piece)).map(({ box, row }) => ({ ...row, touches: shown.flatMap((card, at) => (meets(box, card) ? [at] : [])) }));
  const words = edges
    .filter(({ label, tone }) => label !== null || tone !== "neutral")
    .map(({ fromOrdinal, toOrdinal, label, tone }) => ({ kind: "edge_label" as const, color: tone, strokeWidth: null, geometry: { from: fromOrdinal, to: toOrdinal }, text: label, touches: [fromOrdinal, toOrdinal] }));
  return { rows: [...kind(rounds), ...words, ...kind(drawings)].map((row, ordinal) => ({ ...row, ordinal })), leftOut: gone.size };
}

/**
 * The layer as outsiders read it now. `places` maps each card still shown from its ordinal in
 * the publication to the reader's: one that lies over any other is not shown, and neither is
 * what meets a section dropped for that.
 */
export function annotationWire(rows: readonly Omit<AnnotationRow, "ordinal">[], places: ReadonlyMap<number, number>): CanvasExternalAnnotation[] {
  const covering = (row: Omit<AnnotationRow, "ordinal">) =>
    row.kind === "edge_label" ? null : { box: covered(row.kind, row.geometry, row.text, row.strokeWidth), section: row.kind === "section" };
  const uncovered = rows.filter((row) => !row.touches.every((card) => places.has(card)));
  const lost = uncovered.flatMap((row) => (row.kind === "section" ? [covering(row)!.box] : []));
  const gone = swallow(rows, new Set(uncovered), lost, covering);
  return rows
    .filter((row) => !gone.has(row))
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
