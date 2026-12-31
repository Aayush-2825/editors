/**
 * Changes to a project's canvas and what is published of it (CANVAS-MODE-PLAN §9). Each locks
 * the project, then the canvas, and asks `authorize` again below the lock. Moving a card holds
 * the canvas `FOR SHARE`, so two people move two cards at once; adding holds it
 * `FOR NO KEY UPDATE`, for the limit.
 *
 * Lock order (MASTER §5): projects → project_files → scripts → storyboards → canvases →
 * deliverables → script_versions → storyboard_versions → versions → storyboard_frames →
 * canvas_items → canvas_edges → canvas_shapes → tasks → comments.
 */
import { authorize, loadPolicyContext, type Actor, type PolicyContext, type ResourceAction, type ResourceRef } from "@repo/authz";
import {
  and,
  asc,
  canvases,
  canvasEdges,
  canvasItems,
  canvasPublicationEdges,
  canvasPublicationItems,
  canvasPublications,
  canvasPublicationShapes,
  canvasShapes,
  comments,
  count,
  deliverables,
  desc,
  eq,
  generateId,
  inArray,
  isNull,
  projects,
  oneMore,
  or,
  projectFiles,
  scripts,
  scriptVersions,
  storyboardFrames,
  storyboards,
  storyboardVersions,
  tasks,
  textId,
  valuePerRow,
  versions,
  writeAuditLog,
  type ScopedRepository,
} from "@repo/db";
import {
  CANVAS_EDGE_LIMIT,
  CANVAS_ITEM_LIMIT,
  CANVAS_SIZE_MAX,
  CANVAS_PUBLICATION_LIMIT,
  type AddCanvasEdgeInput,
  type NewCanvasItem,
  type UpdateCanvasEdgeInput,
  type UpdateCanvasItemsInput,
} from "@repo/shared";
import { appendEvent, eventActorOf } from "@repo/commands";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { annotationsOf } from "../lib/canvas-annotations.js";
import { shownOutside, type Shown } from "../lib/canvas-external.js";
import { ApiHttpError } from "../lib/errors.js";
import { assertAllowed } from "../middleware/authz.js";
import { lockProjectsOf } from "./project-locks.js";
import { assertFresh, type AuditSource } from "./support.js";

export type CanvasRow = typeof canvases.$inferSelect;
export type CanvasItemRow = typeof canvasItems.$inferSelect;
export type CanvasEdgeRow = typeof canvasEdges.$inferSelect;
export type PublicationRow = typeof canvasPublications.$inferSelect;
export interface CanvasCaller {
  readonly actor: Actor;
  readonly audit: AuditSource & { readonly actorUserId: string };
}

export const canvasGone = () => new ApiHttpError(404, "CANVAS_NOT_FOUND", "Canvas not found.");
export const publicationGone = () => new ApiHttpError(404, "PUBLICATION_NOT_FOUND", "Publication not found.");
export const cardGone = () => new ApiHttpError(404, "CANVAS_ITEM_NOT_FOUND", "Card not found.");
export const cardChanged = () => new ApiHttpError(409, "CANVAS_CARD_CHANGED", "This card changed. Reload and try again.");
const arrowGone = () => new ApiHttpError(404, "CANVAS_EDGE_NOT_FOUND", "Arrow not found.");
/** One answer whatever is wrong with a target, so that naming one tells nothing about it. */
const targetGone = () => new ApiHttpError(404, "CANVAS_TARGET_NOT_FOUND", "Something you are adding is not available.");
export const canvasFull = () => new ApiHttpError(409, "CANVAS_LIMIT", "This canvas is full. Remove something first.");
const publicationsFull = () => new ApiHttpError(409, "CANVAS_PUBLICATION_LIMIT", `A canvas is published at most ${CANVAS_PUBLICATION_LIMIT} times.`);
const nothingVisible = () =>
  new ApiHttpError(422, "CANVAS_NOTHING_VISIBLE", "Nothing here can be shown to the client yet. Share a video, script or storyboard first.");

/** Throws unless allowed. A canvas hidden from the caller answers as one that never was. */
export function assertCanvasAllowed(policy: PolicyContext, projectId: string, action: ResourceAction<"canvas">): void {
  const decision = authorize(policy, { kind: "canvas", id: projectId }, action);
  if (decision.allow) return;
  if (decision.status === 404) throw canvasGone();
  assertAllowed(decision);
}

const canvasOfProject = (projectId: string) => eq(canvases.projectId, projectId);

export async function judge(tx: ScopedRepository, { actor }: CanvasCaller, projectId: string, action: ResourceAction<"canvas">) {
  assertCanvasAllowed(await loadPolicyContext(tx, actor, { canvasIds: [projectId] }), projectId, action);
}

/** The project, then its canvas, judged as they are under the lock. */
export async function lockCanvas(tx: ScopedRepository, caller: CanvasCaller, projectId: string, action: ResourceAction<"canvas">, mode: "share" | "no key update"): Promise<CanvasRow> {
  if ((await lockProjectsOf(tx, { projectId })).length === 0) throw canvasGone();
  const [row] = await tx.select().from(canvases).where(canvasOfProject(projectId)).for(mode);
  await judge(tx, caller, projectId, action);
  if (!row) throw canvasGone();
  return row;
}

/** The project's canvas held for a count, made by whoever first puts something on it. The project is held already. */
export async function holdOrMakeCanvas(tx: ScopedRepository, caller: CanvasCaller, projectId: string): Promise<CanvasRow> {
  const held = () => tx.select().from(canvases).where(canvasOfProject(projectId)).for("no key update");
  const [found] = await held();
  if (found) return found;
  await judge(tx, caller, projectId, "update");
  await tx.insert(canvases).values({ id: generateId(), workspaceId: tx.workspaceId, projectId, createdById: caller.audit.actorUserId }).onConflictDoNothing();
  const [made] = await held();
  return made!;
}

export const changed = (tx: ScopedRepository, { audit }: CanvasCaller, canvas: Pick<CanvasRow, "id" | "projectId">) =>
  appendEvent(tx, { type: "canvas.changed", aggregate: { id: canvas.projectId, seq: 0 }, actor: eventActorOf(audit), payload: { projectId: canvas.projectId, canvasId: canvas.id } });

const unique = (ids: ReadonlyArray<string | null | undefined>) => [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();

/** The project a comment's subject belongs to, from the rows loaded above it. */
function projectOfComment(policy: PolicyContext, commentId: string): string | null {
  const comment = policy.comments.get(commentId);
  if (!comment) return null;
  if (comment.versionId) return policy.deliverables.get(policy.versions.get(comment.versionId)?.deliverableId ?? "")?.projectId ?? null;
  if (comment.taskId) return policy.tasks.get(comment.taskId)?.projectId ?? null;
  if (comment.scriptId) return policy.scripts.get(comment.scriptId)?.projectId ?? null;
  if (comment.storyboardId) return policy.storyboards.get(comment.storyboardId)?.projectId ?? null;
  return comment.canvasProjectId ?? null;
}

const idsOfKind = (items: readonly NewCanvasItem[], ...kinds: NewCanvasItem["kind"][]) =>
  unique(items.filter((item) => kinds.includes(item.kind)).map((item) => item.ref!.id));

/**
 * Locks the targets of new cards in the lock order, around the canvas, and answers with the
 * columns each card holds. Every target is one of the project's that the caller may view:
 * placing a thing on a board grants nothing.
 */
async function lockTargets(tx: ScopedRepository, { actor }: CanvasCaller, projectId: string, items: readonly NewCanvasItem[], lockBoard: () => Promise<CanvasRow>) {
  const fileIds = idsOfKind(items, "project_file");
  const scriptIds = idsOfKind(items, "script", "script_block");
  const frameIds = idsOfKind(items, "storyboard_frame");
  const videoIds = idsOfKind(items, "deliverable");
  const versionIds = unique(items.map((item) => item.ref?.versionId));
  const taskIds = idsOfKind(items, "task");
  const commentIds = idsOfKind(items, "comment");

  const foundFrames = frameIds.length === 0 ? [] : await tx.select({ id: storyboardFrames.id, storyboardId: storyboardFrames.storyboardId }).from(storyboardFrames).where(inArray(storyboardFrames.id, frameIds));
  const boardIds = unique(foundFrames.map((frame) => frame.storyboardId));

  const files =
    fileIds.length === 0
      ? []
      : await tx.select({ id: projectFiles.id }).from(projectFiles).where(and(inArray(projectFiles.id, fileIds), eq(projectFiles.projectId, projectId), isNull(projectFiles.deletedAt))).orderBy(asc(textId(projectFiles.id))).for("key share");
  // A note on a script goes where the script goes, so its card holds the script too: a move
  // clears only the cards it can see, and takes the script before any canvas.
  const noted = commentIds.length === 0 ? [] : await tx.select({ scriptId: comments.scriptId }).from(comments).where(inArray(comments.id, commentIds));
  const heldScripts = unique([...scriptIds, ...noted.map((row) => row.scriptId)]);
  const ownScripts =
    heldScripts.length === 0
      ? []
      : await tx.select({ id: scripts.id }).from(scripts).where(and(inArray(scripts.id, heldScripts), eq(scripts.projectId, projectId), isNull(scripts.deletedAt))).orderBy(asc(textId(scripts.id))).for("key share");
  const ownBoards =
    boardIds.length === 0
      ? []
      : await tx.select({ id: storyboards.id }).from(storyboards).where(and(inArray(storyboards.id, boardIds), eq(storyboards.projectId, projectId), isNull(storyboards.deletedAt))).orderBy(asc(textId(storyboards.id))).for("key share");

  const canvas = await lockBoard();

  const videos =
    videoIds.length === 0
      ? []
      : await tx.select({ id: deliverables.id }).from(deliverables).where(and(inArray(deliverables.id, videoIds), eq(deliverables.projectId, projectId), isNull(deliverables.deletedAt))).orderBy(asc(textId(deliverables.id))).for("key share");
  const cuts =
    versionIds.length === 0
      ? []
      : await tx.select({ id: versions.id, deliverableId: versions.deliverableId }).from(versions).where(and(inArray(versions.id, versionIds), isNull(versions.deletedAt))).orderBy(asc(textId(versions.id))).for("key share");
  const frames =
    frameIds.length === 0
      ? []
      : await tx.select({ id: storyboardFrames.id, storyboardId: storyboardFrames.storyboardId }).from(storyboardFrames).where(and(inArray(storyboardFrames.id, frameIds), isNull(storyboardFrames.deletedAt))).orderBy(asc(textId(storyboardFrames.id))).for("key share");
  const ownTasks =
    taskIds.length === 0
      ? []
      : await tx.select({ id: tasks.id }).from(tasks).where(and(inArray(tasks.id, taskIds), eq(tasks.projectId, projectId))).orderBy(asc(textId(tasks.id))).for("key share");
  const notes =
    commentIds.length === 0
      ? []
      : await tx.select({ id: comments.id }).from(comments).where(and(inArray(comments.id, commentIds), isNull(comments.deletedAt))).orderBy(asc(textId(comments.id))).for("key share");

  const policy = await loadPolicyContext(tx, actor, {
    canvasIds: [projectId],
    projectFileIds: fileIds,
    scriptIds,
    storyboardIds: boardIds,
    deliverableIds: videoIds,
    versionIds,
    taskIds,
    commentIds,
  });
  assertCanvasAllowed(policy, projectId, "update");

  const has = (rows: readonly { id: string }[], id: string) => rows.some((row) => row.id === id);
  const may = (ref: ResourceRef) => authorize(policy, ref, "view").allow;
  const columns = items.map((item) => {
    const none = { deliverableId: null, versionId: null, projectFileId: null, taskId: null, scriptId: null, scriptBlockId: null, storyboardId: null, storyboardFrameId: null, commentId: null };
    const ref = item.ref;
    switch (item.kind) {
      case "note":
      case "section":
        return none;
      case "deliverable": {
        const version = ref!.versionId === undefined || cuts.some((cut) => cut.id === ref!.versionId && cut.deliverableId === ref!.id);
        if (!has(videos, ref!.id) || !version || !may({ kind: "deliverable", id: ref!.id }) || (ref!.versionId !== undefined && !may({ kind: "version", id: ref!.versionId }))) throw targetGone();
        return { ...none, deliverableId: ref!.id, versionId: ref!.versionId ?? null };
      }
      case "project_file":
        if (!has(files, ref!.id) || !may({ kind: "project_file", id: ref!.id })) throw targetGone();
        return { ...none, projectFileId: ref!.id };
      case "script":
      case "script_block":
        if (!has(ownScripts, ref!.id) || !may({ kind: "script", id: ref!.id })) throw targetGone();
        return { ...none, scriptId: ref!.id, scriptBlockId: ref!.blockId ?? null };
      case "storyboard_frame": {
        const frame = frames.find((row) => row.id === ref!.id);
        if (!frame || !has(ownBoards, frame.storyboardId) || !may({ kind: "storyboard", id: frame.storyboardId })) throw targetGone();
        return { ...none, storyboardId: frame.storyboardId, storyboardFrameId: frame.id };
      }
      case "task":
        if (!has(ownTasks, ref!.id) || !may({ kind: "task", id: ref!.id })) throw targetGone();
        return { ...none, taskId: ref!.id };
      case "comment":
        if (!has(notes, ref!.id) || !may({ kind: "comment", id: ref!.id }) || projectOfComment(policy, ref!.id) !== projectId) throw targetGone();
        return { ...none, commentId: ref!.id };
    }
  });
  return { canvas, columns };
}

/** Each card's place in the stack; cards that share a key stay ordered by id. */
const stackOf = async (tx: ScopedRepository, canvasId: string) =>
  tx.select({ id: canvasItems.id, stackKey: canvasItems.stackKey }).from(canvasItems).where(eq(canvasItems.canvasId, canvasId)).orderBy(asc(canvasItems.stackKey), asc(textId(canvasItems.id)));

export type ItemUpdate = { readonly id: string } & ({ readonly status: "ok" | "stale"; readonly item: CanvasItemRow } | { readonly status: "gone" });

export const canvasCommands = {
  /** The caller has been allowed `update` on the project's canvas. The first card makes the board. */
  addItems: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, items: readonly NewCanvasItem[], complete: (tx: ScopedRepository, rows: CanvasItemRow[]) => Promise<void>): Promise<CanvasItemRow[]> =>
    repo.transaction(async (tx) => {
      if ((await lockProjectsOf(tx, { projectId })).length === 0) throw canvasGone();
      const { canvas, columns } = await lockTargets(tx, caller, projectId, items, () => holdOrMakeCanvas(tx, caller, projectId));
      const [held] = await tx.select({ total: count() }).from(canvasItems).where(eq(canvasItems.canvasId, canvas.id));
      if (held!.total + items.length > CANVAS_ITEM_LIMIT) throw canvasFull();
      const [top] = await tx.select({ stackKey: canvasItems.stackKey }).from(canvasItems).where(eq(canvasItems.canvasId, canvas.id)).orderBy(desc(canvasItems.stackKey)).limit(1);
      const keys = generateNKeysBetween(top?.stackKey ?? null, null, items.length);
      const rows = await tx
        .insert(canvasItems)
        .values(
          items.map(({ kind, x, y, width, height, noteText, title, tone }, at) => ({
            ...columns[at]!,
            id: generateId(),
            workspaceId: tx.workspaceId,
            projectId,
            canvasId: canvas.id,
            kind,
            x,
            y,
            width,
            height,
            stackKey: keys[at]!,
            noteText: noteText ?? null,
            title: title ?? null,
            tone: tone ?? ("neutral" as const),
            createdById: caller.audit.actorUserId,
          })),
        )
        .returning();
      await changed(tx, caller, canvas);
      await complete(tx, rows);
      return rows;
    }),

  /** One statement each for the lock, the update and the event, however many cards move. */
  updateItems: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, { items }: UpdateCanvasItemsInput): Promise<ItemUpdate[]> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "share");
      const rows = await tx
        .select()
        .from(canvasItems)
        .where(and(eq(canvasItems.canvasId, canvas.id), inArray(canvasItems.id, items.map((item) => item.id))))
        .orderBy(asc(textId(canvasItems.id)))
        .for("update");
      const byId = new Map(rows.map((row) => [row.id, row]));
      const moving = items.filter((item) => byId.get(item.id)?.rowVersion === item.expectedRowVersion);
      if (moving.some((item) => item.noteText !== undefined && byId.get(item.id)!.kind !== "note")) {
        throw new ApiHttpError(422, "NOT_A_NOTE", "Only a note has text.");
      }
      for (const item of moving) {
        const section = byId.get(item.id)!.kind === "section";
        if (item.title !== undefined && !section) throw new ApiHttpError(422, "NOT_A_SECTION", "Only a section has a title.");
        if (!section && Math.max(item.width ?? 0, item.height ?? 0) > CANVAS_SIZE_MAX) throw new ApiHttpError(422, "CARD_TOO_LARGE", `A card is at most ${CANVAS_SIZE_MAX} across.`);
      }

      const stackKeys = new Map<string, string>();
      if (moving.some((item) => item.before !== undefined)) {
        let stack = await stackOf(tx, canvas.id);
        for (const { id, before } of moving) {
          if (before === undefined) continue;
          stack = stack.filter((card) => card.id !== id);
          const at = before === null ? stack.length : stack.findIndex((card) => card.id === before);
          if (at < 0) throw cardGone();
          const [under, over] = [stack[at - 1]?.stackKey ?? null, stack[at]?.stackKey ?? null];
          const key = generateKeyBetween(under, under !== null && over !== null && over <= under ? null : over);
          stack.splice(at, 0, { id, stackKey: key });
          stackKeys.set(id, key);
        }
      }

      const updated = new Map<string, CanvasItemRow>();
      if (moving.length > 0) {
        const set: Record<string, unknown> = { rowVersion: oneMore(canvasItems.rowVersion), updatedAt: new Date() };
        for (const field of ["x", "y", "width", "height", "noteText", "title", "tone"] as const) {
          const values = moving.filter((item) => item[field] !== undefined).map((item) => [item.id, item[field]!] as const);
          if (values.length > 0) set[field] = valuePerRow(canvasItems.id, canvasItems[field], values);
        }
        if (stackKeys.size > 0) set.stackKey = valuePerRow(canvasItems.id, canvasItems.stackKey, [...stackKeys]);
        const written = await tx.update(canvasItems).set(set).where(inArray(canvasItems.id, moving.map((item) => item.id))).returning();
        for (const row of written) updated.set(row.id, row);
        await changed(tx, caller, canvas);
      }
      return items.map(({ id }): ItemUpdate => {
        const now = updated.get(id);
        if (now) return { id, status: "ok", item: now };
        const row = byId.get(id);
        return row ? { id, status: "stale", item: row } : { id, status: "gone" };
      });
    }),

  /** Cards and the arrows on them. One already gone is gone. */
  removeItems: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, ids: readonly string[]): Promise<{ canvasId: string; removed: string[] }> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "share");
      const gone = await removeCards(tx, and(eq(canvasItems.canvasId, canvas.id), inArray(canvasItems.id, [...ids]))!);
      if (gone.length === 0) return { canvasId: canvas.id, removed: gone };
      await writeAuditLog(tx, { ...caller.audit, workspaceId: tx.workspaceId, action: "canvas.items_deleted", targetType: "project", targetId: projectId, metadata: { count: gone.length } });
      await changed(tx, caller, canvas);
      return { canvasId: canvas.id, removed: gone };
    }),

  addEdge: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, { fromItemId, toItemId, label, style, tone }: AddCanvasEdgeInput): Promise<CanvasEdgeRow> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "no key update");
      const [held] = await tx.select({ total: count() }).from(canvasEdges).where(eq(canvasEdges.canvasId, canvas.id));
      if (held!.total >= CANVAS_EDGE_LIMIT) throw canvasFull();
      const ends = await tx
        .select({ id: canvasItems.id })
        .from(canvasItems)
        .where(and(eq(canvasItems.canvasId, canvas.id), inArray(canvasItems.id, [fromItemId, toItemId])))
        .orderBy(asc(textId(canvasItems.id)))
        .for("key share");
      if (ends.length !== 2) throw cardGone();
      const [edge] = await tx
        .insert(canvasEdges)
        .values({ id: generateId(), workspaceId: tx.workspaceId, canvasId: canvas.id, fromItemId, toItemId, label: label || null, ...(style ? { style } : {}), ...(tone ? { tone } : {}) })
        .returning();
      await changed(tx, caller, canvas);
      return edge!;
    }),

  updateEdge: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, edgeId: string, { expectedRowVersion, label, style, tone }: UpdateCanvasEdgeInput): Promise<CanvasEdgeRow> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "share");
      const edge = await edgeOf(tx, canvas.id, edgeId);
      assertFresh("canvas_edge", edge, expectedRowVersion, (current) => current);
      const [updated] = await tx
        .update(canvasEdges)
        .set({ ...(label === undefined ? {} : { label: label || null }), ...(style ? { style } : {}), ...(tone ? { tone } : {}), rowVersion: oneMore(canvasEdges.rowVersion) })
        .where(eq(canvasEdges.id, edgeId))
        .returning();
      await changed(tx, caller, canvas);
      return updated!;
    }),

  /** Answers with the board it was on. */
  removeEdge: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, edgeId: string, expectedRowVersion: number): Promise<string> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "update", "share");
      const edge = await edgeOf(tx, canvas.id, edgeId);
      assertFresh("canvas_edge", edge, expectedRowVersion, (current) => current);
      await tx.delete(canvasEdges).where(eq(canvasEdges.id, edgeId));
      await changed(tx, caller, canvas);
      return canvas.id;
    }),

  /** Keeps only what a client can see now, with the arrows that still have both ends. */
  publish: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, { tellClient, includeAnnotations }: { tellClient: boolean; includeAnnotations: boolean }, complete: (tx: ScopedRepository, row: PublicationRow) => Promise<void>): Promise<PublicationRow> =>
    repo.transaction(async (tx) => {
      if ((await lockProjectsOf(tx, { projectId })).length === 0) throw canvasGone();
      const [found] = await tx.select({ id: canvases.id }).from(canvases).where(canvasOfProject(projectId));
      if (found) {
        const named = await tx.select({ scriptId: canvasItems.scriptId, storyboardId: canvasItems.storyboardId }).from(canvasItems).where(eq(canvasItems.canvasId, found.id));
        const scriptIds = unique(named.map((row) => row.scriptId));
        const boardIds = unique(named.map((row) => row.storyboardId));
        if (scriptIds.length > 0) await tx.select({ id: scripts.id }).from(scripts).where(inArray(scripts.id, scriptIds)).orderBy(asc(textId(scripts.id))).for("key share");
        if (boardIds.length > 0) await tx.select({ id: storyboards.id }).from(storyboards).where(inArray(storyboards.id, boardIds)).orderBy(asc(textId(storyboards.id))).for("key share");
      }
      const [canvas] = await tx.select().from(canvases).where(canvasOfProject(projectId)).for("no key update");
      await judge(tx, caller, projectId, "publish_version");
      if (!canvas) throw nothingVisible();
      const [last] = await tx.select({ number: canvasPublications.number }).from(canvasPublications).where(eq(canvasPublications.canvasId, canvas.id)).orderBy(desc(canvasPublications.number)).limit(1);
      if ((last?.number ?? 0) >= CANVAS_PUBLICATION_LIMIT) throw publicationsFull();

      const cards = await boardCards(tx, canvas.id);
      // What the cards might show, held in the lock order; then asked again as it is now.
      await lockShown(tx, (await shownOutside(tx, projectId, cards)).filter((shown) => shown !== null));
      const { items, edges, annotations } = await publishable(tx, projectId, canvas.id, cards);
      if (items.length === 0) throw nothingVisible();

      const id = generateId();
      const [company] = await tx.select({ clientId: projects.clientId }).from(projects).where(eq(projects.id, projectId));
      const [publication] = await tx
        .insert(canvasPublications)
        .values({ id, workspaceId: tx.workspaceId, projectId, clientId: company!.clientId, canvasId: canvas.id, number: (last?.number ?? 0) + 1, publishedById: caller.audit.actorUserId })
        .returning();
      await tx.insert(canvasPublicationItems).values(items.map(({ shown, ...place }) => ({ ...shown.refs, ...place, kind: shown.kind, workspaceId: tx.workspaceId, publicationId: id })));
      if (edges.length > 0) await tx.insert(canvasPublicationEdges).values(edges.map(({ fromOrdinal, toOrdinal, style }) => ({ fromOrdinal, toOrdinal, style, workspaceId: tx.workspaceId, publicationId: id })));
      // In parts, so that a full board stays within what one statement may bind.
      const layer = includeAnnotations ? annotations.rows : [];
      for (let from = 0; from < layer.length; from += 1000) {
        await tx.insert(canvasPublicationShapes).values(layer.slice(from, from + 1000).map((row) => ({ ...row, workspaceId: tx.workspaceId, publicationId: id })));
      }
      await tx.update(canvases).set({ currentPublicationId: id, rowVersion: oneMore(canvases.rowVersion), updatedAt: new Date() }).where(eq(canvases.id, canvas.id));
      await writeAuditLog(tx, { ...caller.audit, workspaceId: tx.workspaceId, action: "canvas.published", targetType: "project", targetId: projectId, metadata: { publicationId: id, number: publication!.number, items: items.length } });
      await appendEvent(tx, { type: "canvas.published", aggregate: { id: projectId, seq: publication!.number }, actor: eventActorOf(caller.audit), payload: { projectId, canvasId: canvas.id, publicationId: id, number: publication!.number, ...(tellClient ? { tellClient } : {}) } });
      await complete(tx, publication!);
      return publication!;
    }),

  withdraw: (repo: ScopedRepository, caller: CanvasCaller, projectId: string, publicationId: string): Promise<void> =>
    repo.transaction(async (tx) => {
      const canvas = await lockCanvas(tx, caller, projectId, "publish_version", "no key update");
      const [publication] = await tx.select().from(canvasPublications).where(and(eq(canvasPublications.id, publicationId), eq(canvasPublications.canvasId, canvas.id))).for("no key update");
      if (!publication) throw publicationGone();
      if (publication.withdrawnAt !== null) return;
      await tx.update(canvasPublications).set({ withdrawnAt: new Date() }).where(eq(canvasPublications.id, publicationId));
      await writeAuditLog(tx, { ...caller.audit, workspaceId: tx.workspaceId, action: "canvas.withdrawn", targetType: "project", targetId: projectId, metadata: { publicationId, number: publication.number } });
      await changed(tx, caller, canvas);
    }),
};

/**
 * Withdraws whatever of this project's canvas is published, in the move that gives the project
 * to another company: what was published was published for the one before. The caller holds the
 * project FOR UPDATE, so no publish, withdraw or card change runs meanwhile.
 *
 * Locks (MASTER §5): scripts → storyboards → canvas, ahead of the deliverables the caller
 * goes on to take for the review seats.
 */
export async function withdrawOnMove(tx: ScopedRepository, caller: CanvasCaller, projectId: string): Promise<void> {
  const [found] = await tx.select({ id: canvases.id }).from(canvases).where(canvasOfProject(projectId));
  if (!found) return;
  await tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.projectId, projectId)).orderBy(asc(textId(scripts.id))).for("key share");
  await tx.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.projectId, projectId)).orderBy(asc(textId(storyboards.id))).for("key share");
  const [canvas] = await tx.select().from(canvases).where(canvasOfProject(projectId)).for("no key update");
  const live = await tx
    .select({ id: canvasPublications.id, number: canvasPublications.number })
    .from(canvasPublications)
    .where(and(eq(canvasPublications.canvasId, canvas!.id), isNull(canvasPublications.withdrawnAt)))
    .orderBy(asc(textId(canvasPublications.id)))
    .for("no key update");
  if (live.length === 0) return;
  await tx.update(canvasPublications).set({ withdrawnAt: new Date() }).where(inArray(canvasPublications.id, live.map((row) => row.id)));
  for (const { id: publicationId, number } of live) {
    await writeAuditLog(tx, { ...caller.audit, workspaceId: tx.workspaceId, action: "canvas.withdrawn", targetType: "project", targetId: projectId, metadata: { publicationId, number, cause: "company_changed" } });
  }
  await changed(tx, caller, canvas!);
}

/**
 * Deletes the matching cards and the arrows on them. The cards are locked first, in ascending id
 * order, then every arrow at either end of any of them, also in one ascending order, so that two
 * deletes and a move never wait on each other. The caller holds their canvases.
 */
export async function removeCards(tx: ScopedRepository, which: ReturnType<typeof eq>): Promise<string[]> {
  const found = await tx.select({ id: canvasItems.id }).from(canvasItems).where(which).orderBy(asc(textId(canvasItems.id))).for("update");
  const gone = found.map((row) => row.id);
  if (gone.length === 0) return [];
  const drawn = await tx
    .select({ id: canvasEdges.id })
    .from(canvasEdges)
    .where(or(inArray(canvasEdges.fromItemId, gone), inArray(canvasEdges.toItemId, gone)))
    .orderBy(asc(textId(canvasEdges.id)))
    .for("update");
  if (drawn.length > 0) await tx.delete(canvasEdges).where(inArray(canvasEdges.id, drawn.map((edge) => edge.id)));
  await tx.delete(canvasItems).where(inArray(canvasItems.id, gone));
  return gone;
}

async function edgeOf(tx: ScopedRepository, canvasId: string, edgeId: string): Promise<CanvasEdgeRow> {
  const [edge] = await tx.select().from(canvasEdges).where(and(eq(canvasEdges.id, edgeId), eq(canvasEdges.canvasId, canvasId))).for("update");
  if (!edge) throw arrowGone();
  return edge;
}

/** The cards of the live board, lowest in the stack first. */
export const boardCards = (repo: ScopedRepository, canvasId: string) =>
  repo.select().from(canvasItems).where(eq(canvasItems.canvasId, canvasId)).orderBy(asc(canvasItems.stackKey), asc(textId(canvasItems.id)));

async function lockShown(tx: ScopedRepository, shown: readonly Shown[]): Promise<void> {
  const videoIds = unique(shown.map((card) => card.refs.deliverableId));
  const takeIds = unique(shown.map((card) => card.refs.scriptVersionId));
  const boardVersionIds = unique(shown.map((card) => card.refs.storyboardVersionId));
  const cutIds = unique(shown.map((card) => card.refs.versionId));
  const frameIds = unique(shown.map((card) => card.refs.storyboardFrameId));
  if (videoIds.length > 0) await tx.select({ id: deliverables.id }).from(deliverables).where(inArray(deliverables.id, videoIds)).orderBy(asc(textId(deliverables.id))).for("key share");
  if (takeIds.length > 0) await tx.select({ id: scriptVersions.id }).from(scriptVersions).where(inArray(scriptVersions.id, takeIds)).orderBy(asc(textId(scriptVersions.id))).for("key share");
  if (boardVersionIds.length > 0) await tx.select({ id: storyboardVersions.id }).from(storyboardVersions).where(inArray(storyboardVersions.id, boardVersionIds)).orderBy(asc(textId(storyboardVersions.id))).for("key share");
  if (cutIds.length > 0) await tx.select({ id: versions.id }).from(versions).where(inArray(versions.id, cutIds)).orderBy(asc(textId(versions.id))).for("key share");
  if (frameIds.length > 0) await tx.select({ id: storyboardFrames.id }).from(storyboardFrames).where(inArray(storyboardFrames.id, frameIds)).orderBy(asc(textId(storyboardFrames.id))).for("key share");
}

/** What would be published now: the cards a client can see, moved so that the first is at the origin. */
export async function publishable(repo: ScopedRepository, projectId: string, canvasId: string, board: readonly CanvasItemRow[]) {
  // A section is part of the annotation layer, not a card: it is neither shown here nor counted as hidden.
  const sections = board.filter((item) => item.kind === "section");
  const cards = board.filter((item) => item.kind !== "section");
  const shown = await shownOutside(repo, projectId, cards);
  const kept = cards.flatMap((card, at) => (shown[at] ? [{ card, shown: shown[at] }] : []));
  const left = Math.min(...kept.map(({ card }) => card.x));
  const top = Math.min(...kept.map(({ card }) => card.y));
  const items = kept.map(({ card, shown }, ordinal) => ({ ordinal, x: card.x - left, y: card.y - top, width: card.width, height: card.height, shown }));
  const ordinalOf = new Map(kept.map(({ card }, ordinal) => [card.id, ordinal]));
  // Oldest first, as the board draws them, so that of two arrows one way the one on top is kept.
  const drawn = kept.length === 0 ? [] : await repo.select().from(canvasEdges).where(eq(canvasEdges.canvasId, canvasId)).orderBy(asc(canvasEdges.createdAt), asc(textId(canvasEdges.id)));
  const edges = new Map<string, { fromOrdinal: number; toOrdinal: number; style: CanvasEdgeRow["style"]; label: string | null; tone: CanvasEdgeRow["tone"] }>();
  /** Words or a colour of an arrow that a newer one covers. */
  let covered = 0;
  for (const { fromItemId, toItemId, style, label, tone } of drawn) {
    const [fromOrdinal, toOrdinal] = [ordinalOf.get(fromItemId), ordinalOf.get(toItemId)];
    if (fromOrdinal === undefined || toOrdinal === undefined) continue;
    const under = edges.get(`${fromOrdinal}:${toOrdinal}`);
    if (under && (under.label !== null || under.tone !== "neutral")) covered += 1;
    edges.set(`${fromOrdinal}:${toOrdinal}`, { fromOrdinal, toOrdinal, style, label, tone });
  }
  const shapes =
    kept.length === 0
      ? []
      : await repo
          .select()
          .from(canvasShapes)
          .where(and(eq(canvasShapes.canvasId, canvasId), isNull(canvasShapes.deletedAt)))
          .orderBy(asc(canvasShapes.z), asc(textId(canvasShapes.id)));
  const annotations =
    kept.length === 0
      ? { rows: [], leftOut: 0 }
      : annotationsOf({ kept: kept.map(({ card }) => card), dropped: cards.filter((card) => !ordinalOf.has(card.id)), origin: { left, top }, sections, edges: [...edges.values()], shapes });
  return { items, edges: [...edges.values()], hidden: cards.length - kept.length, annotations: { rows: annotations.rows, leftOut: annotations.leftOut + covered } };
}
