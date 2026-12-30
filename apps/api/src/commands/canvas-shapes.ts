/**
 * Drawings on a project's board (OV-API-SPEC §5). Each write holds the project, then the
 * canvas, then the shape rows in ascending id (MASTER §5). Adding and restoring count under
 * `FOR NO KEY UPDATE`; changing and removing hold the canvas `FOR SHARE`. A removal keeps
 * the row, so that it can be undone.
 */
import { and, asc, canvasShapes, count, desc, eq, generateId, inArray, isNull, oneMore, textId, valuePerRow, writeAuditLog, type ScopedRepository } from "@repo/db";
import {
  CANVAS_SHAPE_GEOMETRY_BYTES,
  CANVAS_SHAPE_LIMIT,
  CANVAS_SHAPE_ROW_LIMIT,
  drawingShapeSchema,
  jsonbTextBytes,
  type CanvasShapeWire,
  type DrawingGeometry,
  type DrawingShape,
  type NewCanvasShape,
  type PickCanvasShapesInput,
  type UpdateCanvasShapesInput,
} from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { canvasFull, canvasGone, changed, holdOrMakeCanvas, judge, lockCanvas, type CanvasCaller } from "./canvas.js";
import { lockProjectsOf } from "./project-locks.js";

export type CanvasShapeRow = typeof canvasShapes.$inferSelect;
export type ShapeResult = { readonly id: string } & ({ readonly status: "ok" | "stale"; readonly shape: CanvasShapeRow } | { readonly status: "gone" });

export const toShapeWire = ({ id, kind, color, strokeWidth, geometry, z, rowVersion }: CanvasShapeRow): CanvasShapeWire => ({ id, kind, color, width: strokeWidth, geometry, z, rowVersion });

const shapeTaken = () => new ApiHttpError(409, "CANVAS_SHAPE_EXISTS", "That drawing id is already used.");
const shapeInvalid = () => new ApiHttpError(422, "CANVAS_SHAPE_INVALID", "That drawing cannot be saved.");

/** The fields of a shape's kind; refused if `jsonb` would hold more than the column does. */
function geometryOf(shape: DrawingShape): DrawingGeometry {
  const geometry = Object.fromEntries(Object.entries(shape).filter(([key]) => !["kind", "color", "width"].includes(key)));
  if (jsonbTextBytes(geometry) > CANVAS_SHAPE_GEOMETRY_BYTES) throw shapeInvalid();
  return geometry as DrawingGeometry;
}

/** One text for equal values, whatever the order of their keys: `jsonb` keeps its own. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item,
  );

/** How many drawings a board shows, and how many rows it holds. The canvas is held. */
async function held(tx: ScopedRepository, canvasId: string) {
  const [[rows], [live]] = await Promise.all([
    tx.select({ total: count() }).from(canvasShapes).where(eq(canvasShapes.canvasId, canvasId)),
    tx.select({ total: count() }).from(canvasShapes).where(and(eq(canvasShapes.canvasId, canvasId), isNull(canvasShapes.deletedAt))),
  ]);
  return { rows: rows!.total, live: live!.total };
}

const lockShapes = (tx: ScopedRepository, canvasId: string, ids: readonly string[]) =>
  tx
    .select()
    .from(canvasShapes)
    .where(and(eq(canvasShapes.canvasId, canvasId), inArray(canvasShapes.id, [...ids])))
    .orderBy(asc(textId(canvasShapes.id)))
    .for("update");

const among = (canvasId: string, ids: readonly string[]) => and(eq(canvasShapes.canvasId, canvasId), inArray(canvasShapes.id, [...ids]))!;

/** Each asked-about drawing answered for itself: written, changed meanwhile, or not there. */
const answers = (asked: readonly { id: string }[], written: readonly CanvasShapeRow[], there: ReadonlyMap<string, CanvasShapeRow>) => {
  const done = new Map(written.map((row) => [row.id, row]));
  return asked.map(({ id }): ShapeResult => {
    const now = done.get(id);
    if (now) return { id, status: "ok", shape: now };
    const row = there.get(id);
    return row ? { id, status: "stale", shape: row } : { id, status: "gone" };
  });
};

export const canvasShapeCommands = {
  /** Adding a drawing again under its id, unchanged, answers with the one that is there. */
  add: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, shapes: readonly NewCanvasShape[]): Promise<{ canvasId: string; shapes: CanvasShapeRow[]; added: string[] }> =>
    repo.transaction(async (tx) => {
      if ((await lockProjectsOf(tx, { projectId })).length === 0) throw canvasGone();
      const canvas = await holdOrMakeCanvas(tx, caller, projectId);
      // A board that was there already has not been judged under the lock.
      await judge(tx, caller, projectId, "update");

      const wanted = shapes.map(({ id, ...shape }) => ({ id: id?.toLowerCase() ?? generateId(), kind: shape.kind, color: shape.color, strokeWidth: shape.width, geometry: geometryOf(shape) }));
      const there = new Map((await tx.select().from(canvasShapes).where(among(canvas.id, wanted.map((shape) => shape.id)))).map((row) => [row.id, row]));
      for (const shape of wanted) {
        const row = there.get(shape.id);
        if (!row) continue;
        const same = row.deletedAt === null && row.kind === shape.kind && row.color === shape.color && row.strokeWidth === shape.strokeWidth && stable(row.geometry) === stable(shape.geometry);
        if (!same) throw shapeTaken();
      }
      const fresh = wanted.filter((shape) => !there.has(shape.id));
      if (fresh.length > 0) {
        const total = await held(tx, canvas.id);
        if (total.live + fresh.length > CANVAS_SHAPE_LIMIT || total.rows + fresh.length > CANVAS_SHAPE_ROW_LIMIT) throw canvasFull();
        const [top] = await tx.select({ z: canvasShapes.z }).from(canvasShapes).where(eq(canvasShapes.canvasId, canvas.id)).orderBy(desc(canvasShapes.z)).limit(1);
        const made = await tx
          .insert(canvasShapes)
          .values(fresh.map((shape, at) => ({ ...shape, workspaceId: tx.workspaceId, canvasId: canvas.id, z: (top?.z ?? -1) + 1 + at, createdById: caller.audit.actorUserId })))
          .returning();
        for (const row of made) there.set(row.id, row);
        await changed(tx, caller, canvas);
      }
      return { canvasId: canvas.id, shapes: wanted.map((shape) => there.get(shape.id)!), added: fresh.map((shape) => shape.id) };
    }),

  update: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, { shapes }: UpdateCanvasShapesInput): Promise<{ canvasId: string; results: ShapeResult[] }> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "share");
      const rows = await lockShapes(tx, canvas.id, shapes.map((shape) => shape.id));
      const live = new Map(rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]));
      const writing = shapes.filter((shape) => live.get(shape.id)?.rowVersion === shape.expectedRowVersion);

      const geometries = writing.flatMap(({ id, geometry }) => {
        if (geometry === undefined) return [];
        // A key every shape has is changed by its own field, never through the geometry.
        if ("kind" in geometry || "color" in geometry || "width" in geometry) throw shapeInvalid();
        const row = live.get(id)!;
        const parsed = drawingShapeSchema("board").safeParse({ ...geometry, kind: row.kind, color: row.color, width: row.strokeWidth });
        if (!parsed.success) throw shapeInvalid();
        return [[id, geometryOf(parsed.data)] as const];
      });

      let written: CanvasShapeRow[] = [];
      if (writing.length > 0) {
        const set: Record<string, unknown> = { rowVersion: oneMore(canvasShapes.rowVersion), updatedAt: new Date() };
        const colors = writing.flatMap((shape) => (shape.color ? [[shape.id, shape.color] as const] : []));
        const widths = writing.flatMap((shape) => (shape.width ? [[shape.id, shape.width] as const] : []));
        const places = writing.flatMap((shape) => (shape.z === undefined ? [] : [[shape.id, shape.z] as const]));
        if (colors.length > 0) set.color = valuePerRow(canvasShapes.id, canvasShapes.color, colors);
        if (widths.length > 0) set.strokeWidth = valuePerRow(canvasShapes.id, canvasShapes.strokeWidth, widths);
        if (places.length > 0) set.z = valuePerRow(canvasShapes.id, canvasShapes.z, places);
        if (geometries.length > 0) set.geometry = valuePerRow(canvasShapes.id, canvasShapes.geometry, geometries.map(([id, geometry]) => [id, JSON.stringify(geometry)] as const));
        written = await tx.update(canvasShapes).set(set).where(among(canvas.id, writing.map((shape) => shape.id))).returning();
        await changed(tx, caller, canvas);
      }
      return { canvasId: canvas.id, results: answers(shapes, written, live) };
    }),

  remove: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, { shapes }: PickCanvasShapesInput): Promise<{ canvasId: string; results: ShapeResult[] }> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "share");
      const rows = await lockShapes(tx, canvas.id, shapes.map((shape) => shape.id));
      const live = new Map(rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]));
      const going = shapes.filter((shape) => live.get(shape.id)?.rowVersion === shape.expectedRowVersion).map((shape) => shape.id);
      let written: CanvasShapeRow[] = [];
      if (going.length > 0) {
        written = await tx
          .update(canvasShapes)
          .set({ deletedAt: new Date(), deletedById: caller.audit.actorUserId, rowVersion: oneMore(canvasShapes.rowVersion), updatedAt: new Date() })
          .where(among(canvas.id, going))
          .returning();
        await writeAuditLog(tx, { ...caller.audit, workspaceId: tx.workspaceId, action: "canvas.shapes_deleted", targetType: "project", targetId: projectId, metadata: { count: written.length } });
        await changed(tx, caller, canvas);
      }
      return { canvasId: canvas.id, results: answers(shapes, written, live) };
    }),

  restore: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, { shapes }: PickCanvasShapesInput): Promise<{ canvasId: string; results: ShapeResult[] }> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "no key update");
      const rows = await lockShapes(tx, canvas.id, shapes.map((shape) => shape.id));
      const there = new Map(rows.map((row) => [row.id, row]));
      const back = shapes.filter((shape) => there.get(shape.id)?.deletedAt != null && there.get(shape.id)!.rowVersion === shape.expectedRowVersion).map((shape) => shape.id);
      let written: CanvasShapeRow[] = [];
      if (back.length > 0) {
        if ((await held(tx, canvas.id)).live + back.length > CANVAS_SHAPE_LIMIT) throw canvasFull();
        written = await tx
          .update(canvasShapes)
          .set({ deletedAt: null, deletedById: null, rowVersion: oneMore(canvasShapes.rowVersion), updatedAt: new Date() })
          .where(among(canvas.id, back))
          .returning();
        await changed(tx, caller, canvas);
      }
      return { canvasId: canvas.id, results: answers(shapes, written, there) };
    }),
};
