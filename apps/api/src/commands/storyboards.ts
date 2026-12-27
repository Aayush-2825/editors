/**
 * Changes to a storyboard and its frames (STORYBOARDS-PLAN §4). Each locks the board's row
 * and asks `authorize` again below the lock. A frame's edit or move holds the board
 * `FOR SHARE`, so two people edit two frames at once; adding and removing one holds it
 * `FOR UPDATE`, for the limit.
 *
 * Lock order (MASTER §5): workspaces → projects → scripts → storyboards → deliverables →
 * review_requests → storyboard_versions → storyboard_frames → tasks.
 */
import { authorize, loadPolicyContext, type Actor, type PolicyContext, type ResourceAction, type ResourceRef } from "@repo/authz";
import {
  and,
  asc,
  comments,
  count,
  deliverables,
  desc,
  eq,
  generateId,
  gt,
  isNull,
  not,
  guestSessions,
  shareLinks,
  storyboardExports,
  storyboardFrames,
  storyboardImages,
  storyboards,
  storyboardVersionFrames,
  storyboardVersions,
  scripts,
  sumOrZero,
  tasks,
  textId,
  uploadReservations,
  workspaces,
  writeAuditLog,
  type ScopedRepository,
} from "@repo/db";
import {
  REVIEW_OPEN_CODE,
  REVIEW_OPEN_REASON,
  STORYBOARD_EXPORT_HOURS,
  STORYBOARD_EXPORT_PENDING_MAX,
  STORYBOARD_FRAME_LIMIT,
  type StoryboardExportAudience,
  storageHardStopBytes,
  type CreateFrameInput,
  type CreateStoryboardImageInput,
  type CreateStoryboardInput,
  type FrameLinksInput,
  type PublishStoryboardInput,
  type ReorderFrameInput,
  type UpdateFrameInput,
  type UpdateStoryboardInput,
} from "@repo/shared";
import { appendEvent, eventActorOf, lockSubject, replaceStoryboardVersions, ReviewNotFoundError } from "@repo/commands";
import { buildStoryboardImageKeys } from "@repo/storage";
import { generateKeyBetween } from "fractional-indexing";
import { ApiHttpError } from "../lib/errors.js";
import { assertAllowed } from "../middleware/authz.js";
import { lockProjectsOf } from "./project-locks.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

export type StoryboardRow = typeof storyboards.$inferSelect;
export type FrameRow = typeof storyboardFrames.$inferSelect;
export type ImageRow = typeof storyboardImages.$inferSelect;
export type VersionRow = typeof storyboardVersions.$inferSelect;
export interface StoryboardCaller {
  readonly actor: Actor;
  readonly audit: AuditSource & { readonly actorUserId: string };
}

export interface ExportCaller {
  readonly audit: AuditSource & { readonly actorUserId: string | null };
  readonly guest?: { readonly shareLinkId: string; readonly sessionId: string };
}

export const storyboardGone = () => new ApiHttpError(404, "STORYBOARD_NOT_FOUND", "Storyboard not found.");
export const frameGone = () => new ApiHttpError(404, "FRAME_NOT_FOUND", "Frame not found.");
const videoGone = () => new ApiHttpError(404, "DELIVERABLE_NOT_FOUND", "Video not found.");
const frameLimit = () => new ApiHttpError(409, "FRAME_LIMIT", `A board holds up to ${STORYBOARD_FRAME_LIMIT} frames.`);
const imageGone = () => new ApiHttpError(404, "IMAGE_NOT_FOUND", "Image not found.");
export const imageRejected = () => new ApiHttpError(422, "IMAGE_REJECTED", "Use a PNG, JPEG or WebP image up to 25 MB.");
const taskGone = () => new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
const linkedScriptGone = () => new ApiHttpError(404, "SCRIPT_NOT_FOUND", "Script not found.");
export const storyboardVersionGone = () => new ApiHttpError(404, "VERSION_NOT_FOUND", "Version not found.");
const emptyBoard = () => new ApiHttpError(422, "STORYBOARD_EMPTY", "Add at least one frame before publishing.");
const neighbourMoved = () => new ApiHttpError(409, "NEIGHBOUR_MOVED", "Someone else moved a frame here. Showing the latest order.");

/** Throws unless allowed. One hidden from the caller answers as one that never was. */
export function assertStoryboardAllowed(policy: PolicyContext, storyboardId: string, action: ResourceAction<"storyboard">): void {
  const decision = authorize(policy, { kind: "storyboard", id: storyboardId }, action);
  if (decision.allow) return;
  if (decision.status === 404) throw storyboardGone();
  if (decision.reason === "state") {
    if (decision.code === "HAS_REVIEW_HISTORY") {
      throw new ApiHttpError(409, "HAS_REVIEW_HISTORY", "This has been reviewed, so it stays in its project. Archive it instead.");
    }
    throw action === "unarchive"
      ? new ApiHttpError(409, "STORYBOARD_NOT_ARCHIVED", "This storyboard is not archived.")
      : new ApiHttpError(409, "STORYBOARD_ARCHIVED", "This storyboard is archived. Put it back first.");
  }
  assertAllowed(decision);
}

/** The board's project, then the board, judged as they are under the lock. */
async function lockBoard(
  tx: ScopedRepository,
  { actor }: StoryboardCaller,
  storyboardId: string,
  action: ResourceAction<"storyboard">,
  mode: "share" | "update",
  /** What stands before boards in the lock order, after their project. */
  first?: () => Promise<unknown>,
): Promise<StoryboardRow> {
  const [found] = await tx.select({ projectId: storyboards.projectId }).from(storyboards).where(eq(storyboards.id, storyboardId)).limit(1);
  if (!found || (await lockProjectsOf(tx, { projectId: found.projectId })).length === 0) throw storyboardGone();
  await first?.();
  const [row] = await tx.select().from(storyboards).where(and(eq(storyboards.id, storyboardId), isNull(storyboards.deletedAt))).for(mode);
  if (!row) throw storyboardGone();
  assertStoryboardAllowed(await loadPolicyContext(tx, actor, { storyboardIds: [storyboardId] }), storyboardId, action);
  return row;
}

/** A video the board is attached to is one of its project that the caller sees. */
async function lockVideo(tx: ScopedRepository, { actor }: StoryboardCaller, projectId: string, deliverableId: string) {
  const [video] = await tx
    .select({ id: deliverables.id })
    .from(deliverables)
    .where(and(eq(deliverables.id, deliverableId), eq(deliverables.projectId, projectId), isNull(deliverables.deletedAt)))
    .for("key share");
  const policy = await loadPolicyContext(tx, actor, { deliverableIds: [deliverableId] });
  if (!video || !authorize(policy, { kind: "deliverable", id: deliverableId }, "view").allow) throw videoGone();
}

const writeAudit = (tx: ScopedRepository, { audit }: StoryboardCaller, action: string, storyboardId: string, metadata: Record<string, unknown> = {}) =>
  writeAuditLog(tx, { ...audit, workspaceId: tx.workspaceId, action, targetType: "storyboard", targetId: storyboardId, metadata });

const updateBoard = (tx: ScopedRepository, row: StoryboardRow, expectedRowVersion: number, set: Partial<typeof storyboards.$inferInsert>) => {
  assertFresh("storyboard", row, expectedRowVersion, (current) => current);
  return versioned("storyboard", (current: StoryboardRow) => current, storyboardGone, () =>
    tx.updateVersioned(storyboards, { id: row.id, expectedRowVersion, set: { ...set, updatedAt: new Date() } }),
  );
};

const imageOf = (storyboardId: string, imageId: string) => and(eq(storyboardImages.id, imageId), eq(storyboardImages.storyboardId, storyboardId));

/** A frame shows an image of its own board. */
async function assertImage(tx: ScopedRepository, storyboardId: string, imageId: string | null | undefined): Promise<void> {
  if (!imageId) return;
  const [image] = await tx.select({ id: storyboardImages.id }).from(storyboardImages).where(imageOf(storyboardId, imageId));
  if (!image) throw imageGone();
}

const liveFramesOf = (storyboardId: string) => and(eq(storyboardFrames.storyboardId, storyboardId), isNull(storyboardFrames.deletedAt));

async function frameOf(tx: ScopedRepository, storyboardId: string, frameId: string): Promise<FrameRow> {
  const [frame] = await tx.select().from(storyboardFrames).where(and(liveFramesOf(storyboardId), eq(storyboardFrames.id, frameId))).for("update");
  if (!frame) throw frameGone();
  return frame;
}

const updateFrameRow = (tx: ScopedRepository, frame: FrameRow, expectedRowVersion: number, set: Partial<typeof storyboardFrames.$inferInsert>) => {
  assertFresh("storyboard_frame", frame, expectedRowVersion, (current) => current);
  return versioned("storyboard_frame", (current: FrameRow) => current, frameGone, () =>
    tx.updateVersioned(storyboardFrames, { id: frame.id, expectedRowVersion, set: { ...set, updatedAt: new Date() } }),
  );
};

/** A key between two frames a move names, or null when the board is not as the caller saw it. */
async function keyBetween(tx: ScopedRepository, storyboardId: string, frameId: string, { afterId, beforeId }: ReorderFrameInput): Promise<string | null> {
  const others = await tx
    .select({ id: storyboardFrames.id, position: storyboardFrames.position })
    .from(storyboardFrames)
    .where(and(liveFramesOf(storyboardId), not(eq(storyboardFrames.id, frameId))))
    .orderBy(asc(storyboardFrames.position), asc(textId(storyboardFrames.id)));
  if (afterId === null && beforeId === null) return others.length === 0 ? generateKeyBetween(null, null) : null;
  const after = afterId === null ? -1 : others.findIndex((frame) => frame.id === afterId);
  const before = beforeId === null ? others.length : others.findIndex((frame) => frame.id === beforeId);
  if ((afterId !== null && after < 0) || (beforeId !== null && before < 0) || before <= after) return null;
  // Named at one end only: beside that frame. Frames that share a key stay ordered by id.
  const lower = afterId !== null ? others[after]!.position : (others[before - 1]?.position ?? null);
  const upper = beforeId !== null ? others[before]!.position : null;
  const above = upper ?? others.slice(after + 1).find((frame) => lower === null || frame.position > lower)?.position ?? null;
  return generateKeyBetween(lower, above !== null && lower !== null && above <= lower ? null : above);
}

export const storyboardCommands = {
  /** The caller has been allowed `create_storyboard` on the project. */
  create: (repo: ScopedRepository, caller: StoryboardCaller, projectId: string, input: CreateStoryboardInput): Promise<StoryboardRow> =>
    repo.transaction(async (tx) => {
      if ((await lockProjectsOf(tx, { projectId })).length === 0) throw storyboardGone();
      assertAllowed(authorize(await loadPolicyContext(tx, caller.actor, { projectIds: [projectId] }), { kind: "project", id: projectId }, "create_storyboard"));
      if (input.deliverableId) await lockVideo(tx, caller, projectId, input.deliverableId);
      const id = generateId();
      const [created] = await tx
        .insert(storyboards)
        .values({ ...input, id, workspaceId: tx.workspaceId, projectId, createdById: caller.audit.actorUserId })
        .returning();
      await writeAudit(tx, caller, "storyboard.created", id, { projectId });
      return created!;
    }),

  update: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, { expectedRowVersion, ...set }: UpdateStoryboardInput): Promise<StoryboardRow> =>
    repo.transaction(async (tx) => {
      const row = await lockBoard(tx, caller, storyboardId, "update", "update");
      if (set.deliverableId) await lockVideo(tx, caller, row.projectId, set.deliverableId);
      return updateBoard(tx, row, expectedRowVersion, set);
    }),

  setArchived: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, archived: boolean, expectedRowVersion: number): Promise<StoryboardRow> =>
    repo.transaction(async (tx) => {
      const row = await lockBoard(tx, caller, storyboardId, archived ? "archive" : "unarchive", "update");
      const updated = await updateBoard(tx, row, expectedRowVersion, { archivedAt: archived ? new Date() : null });
      await writeAudit(tx, caller, archived ? "storyboard.archived" : "storyboard.unarchived", storyboardId);
      return updated;
    }),

  /** Soft: the row and everything on it stay. One that was reviewed is refused by `authorize`. */
  remove: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, expectedRowVersion: number): Promise<void> =>
    repo.transaction(async (tx) => {
      const row = await lockBoard(tx, caller, storyboardId, "delete", "update");
      await updateBoard(tx, row, expectedRowVersion, { deletedAt: new Date() });
      await writeAudit(tx, caller, "storyboard.deleted", storyboardId);
    }),

  /** The row of an upload to come. Its bytes count from now, so the quota is judged here. */
  startImage: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, { size }: CreateStoryboardImageInput): Promise<ImageRow> =>
    repo.transaction(async (tx) => {
      // First in the lock order: serialises the quota sum, as for a video's upload.
      const [workspace] = await tx
        .select({ planConfig: workspaces.planConfig })
        .from(workspaces)
        .where(eq(workspaces.id, tx.workspaceId))
        .for("no key update");
      await lockBoard(tx, caller, storyboardId, "update", "share");
      const [usage, [reserved]] = [
        await tx.storageUsage(),
        await tx
          .select({ total: sumOrZero(uploadReservations.reservedBytes) })
          .from(uploadReservations)
          .where(and(eq(uploadReservations.status, "reserved"), gt(uploadReservations.expiresAt, new Date()))),
      ];
      const used = usage.billedBytes + (reserved?.total ?? 0);
      if (!workspace!.planConfig.overageEnabled && used + size > storageHardStopBytes(workspace!.planConfig)) {
        throw new ApiHttpError(413, "QUOTA_EXCEEDED", "Workspace storage burst limit reached. Free space or enable overage billing.");
      }
      const id = generateId();
      const [created] = await tx
        .insert(storyboardImages)
        .values({
          id,
          workspaceId: tx.workspaceId,
          storyboardId,
          originalObjectKey: buildStoryboardImageKeys(tx.workspaceId, storyboardId, id).original,
          sizeBytes: size,
          uploadedById: caller.audit.actorUserId,
        })
        .returning();
      return created!;
    }),

  /**
   * The upload is in: asks the worker to read it. Also the retry of one that failed. The
   * stored object must be the size that was counted.
   */
  completeImage: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, imageId: string, storedBytes: number | null): Promise<ImageRow> =>
    repo.transaction(async (tx) => {
      await lockBoard(tx, caller, storyboardId, "update", "share");
      const [image] = await tx.select().from(storyboardImages).where(imageOf(storyboardId, imageId)).for("update");
      if (!image) throw imageGone();
      if (image.status === "ready") return image;
      if (storedBytes !== image.sizeBytes) throw imageRejected();
      const [waiting] = await tx.update(storyboardImages).set({ status: "uploading" }).where(eq(storyboardImages.id, imageId)).returning();
      await appendEvent(tx, {
        type: "storyboard.image_uploaded",
        aggregate: { id: storyboardId, seq: 0 },
        actor: eventActorOf(caller.audit),
        payload: { workspaceId: tx.workspaceId, imageId },
      });
      return waiting!;
    }),

  /** At the end of the board. The limit is judged under the board's lock. */
  addFrame: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, input: CreateFrameInput): Promise<FrameRow> =>
    repo.transaction(async (tx) => {
      await lockBoard(tx, caller, storyboardId, "update", "update");
      const [live] = await tx.select({ frames: count() }).from(storyboardFrames).where(liveFramesOf(storyboardId));
      if (live!.frames >= STORYBOARD_FRAME_LIMIT) throw frameLimit();
      await assertImage(tx, storyboardId, input.imageId);
      const [last] = await tx
        .select({ position: storyboardFrames.position })
        .from(storyboardFrames)
        .where(liveFramesOf(storyboardId))
        .orderBy(desc(storyboardFrames.position))
        .limit(1);
      const [created] = await tx
        .insert(storyboardFrames)
        .values({ ...input, id: generateId(), workspaceId: tx.workspaceId, storyboardId, position: generateKeyBetween(last?.position ?? null, null) })
        .returning();
      return created!;
    }),

  updateFrame: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, frameId: string, { expectedRowVersion, ...set }: UpdateFrameInput): Promise<FrameRow> =>
    repo.transaction(async (tx) => {
      await lockBoard(tx, caller, storyboardId, "update", "share");
      await assertImage(tx, storyboardId, set.imageId);
      return updateFrameRow(tx, await frameOf(tx, storyboardId, frameId), expectedRowVersion, set);
    }),

  moveFrame: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, frameId: string, input: ReorderFrameInput): Promise<FrameRow> =>
    repo.transaction(async (tx) => {
      await lockBoard(tx, caller, storyboardId, "update", "share");
      const frame = await frameOf(tx, storyboardId, frameId);
      const position = await keyBetween(tx, storyboardId, frameId, input);
      if (position === null) throw neighbourMoved();
      return updateFrameRow(tx, frame, input.expectedRowVersion, { position });
    }),

  /** A frame that was published or commented on stays as a tombstone; any other goes. */
  removeFrame: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, frameId: string, expectedRowVersion: number): Promise<void> =>
    repo.transaction(async (tx) => {
      await lockBoard(tx, caller, storyboardId, "update", "update");
      const frame = await frameOf(tx, storyboardId, frameId);
      const [published] = await tx
        .select({ id: storyboardVersionFrames.frameId })
        .from(storyboardVersionFrames)
        .where(eq(storyboardVersionFrames.frameId, frameId))
        .limit(1);
      const [said] = await tx.select({ id: comments.id }).from(comments).where(eq(comments.storyboardFrameId, frameId)).limit(1);
      if (published ?? said) {
        await updateFrameRow(tx, frame, expectedRowVersion, { deletedAt: new Date() });
      } else {
        assertFresh("storyboard_frame", frame, expectedRowVersion, (current) => current);
        await tx.delete(storyboardFrames).where(eq(storyboardFrames.id, frameId));
      }
    }),
  /**
   * The frame's links, as ids. Each one that changes is in the board's project (a script may be
   * in none) and one the caller sees; one that stays is not asked about again.
   */
  setLinks: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, frameId: string, input: FrameLinksInput): Promise<FrameRow> =>
    repo.transaction(async (tx) => {
      const scriptId = input.script?.id ?? null;
      const board = await lockBoard(tx, caller, storyboardId, "update", "share", async () => {
        if (scriptId) await tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.id, scriptId)).for("key share");
      });
      if (input.deliverableId) await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.id, input.deliverableId)).for("share");
      const [frame] = await tx
        .select()
        .from(storyboardFrames)
        .where(and(eq(storyboardFrames.id, frameId), liveFramesOf(storyboardId)))
        .for("update");
      if (!frame) throw frameGone();
      const taskId = input.taskId !== frame.taskId ? input.taskId : null;
      if (taskId) await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).for("share");

      const script = scriptId !== frame.scriptId ? scriptId : null;
      const video = input.deliverableId !== frame.deliverableId ? input.deliverableId : null;
      const policy = await loadPolicyContext(tx, caller.actor, {
        scriptIds: script ? [script] : [],
        deliverableIds: video ? [video] : [],
        taskIds: taskId ? [taskId] : [],
      });
      const seen = (resource: ResourceRef) => authorize(policy, resource, "view").allow;
      const inProject = (projectId: string | null | undefined) => projectId === board.projectId;
      if (script) {
        const found = policy.scripts.get(script);
        if (!found || !seen({ kind: "script", id: script }) || (found.projectId !== null && !inProject(found.projectId))) throw linkedScriptGone();
      }
      if (video && (!seen({ kind: "deliverable", id: video }) || !inProject(policy.deliverables.get(video)?.projectId))) throw videoGone();
      if (taskId && (!seen({ kind: "task", id: taskId }) || !inProject(policy.tasks.get(taskId)?.projectId))) throw taskGone();

      return updateFrameRow(tx, frame, input.expectedRowVersion, {
        scriptId,
        scriptBlockId: input.script?.blockId ?? null,
        taskId: input.taskId,
        deliverableId: input.deliverableId,
      });
    }),

  /**
   * A task named after the frame, linked to it. A frame that already has one answers with it,
   * so sending the request twice makes one task.
   */
  createTask: (
    repo: ScopedRepository,
    caller: StoryboardCaller,
    storyboardId: string,
    frameId: string,
    expectedRowVersion: number,
    place: { readonly statusId: string; readonly position: string },
  ): Promise<{ frame: FrameRow; taskId: string; created: boolean }> =>
    repo.transaction(async (tx) => {
      const board = await lockBoard(tx, caller, storyboardId, "update", "share");
      const [frame] = await tx
        .select()
        .from(storyboardFrames)
        .where(and(eq(storyboardFrames.id, frameId), liveFramesOf(storyboardId)))
        .for("update");
      if (!frame) throw frameGone();
      if (frame.taskId) return { frame, taskId: frame.taskId, created: false };
      const policy = await loadPolicyContext(tx, caller.actor, { projectIds: [board.projectId] });
      assertAllowed(authorize(policy, { kind: "project", id: board.projectId }, "create_task"));
      assertFresh("storyboard_frame", frame, expectedRowVersion, (current) => current);
      const taskId = generateId();
      const title = (frame.caption.trim() || (frame.shotNumber ? `Shot ${frame.shotNumber}` : "Storyboard frame")).slice(0, 200);
      await tx.insert(tasks).values({ id: taskId, workspaceId: tx.workspaceId, projectId: board.projectId, createdById: caller.audit.actorUserId, title, ...place });
      await writeAuditLog(tx, {
        ...caller.audit,
        workspaceId: tx.workspaceId,
        action: "task.created",
        targetType: "task",
        targetId: taskId,
        metadata: { projectId: board.projectId, statusId: place.statusId, storyboardId, frameId },
      });
      return { frame: await updateFrameRow(tx, frame, expectedRowVersion, { taskId }), taskId, created: true };
    }),

  /**
   * The live frames as they are, kept as the next version: hidden from the client, in place of
   * every older one. `notes` are not copied.
   */
  publish: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string, { label }: PublishStoryboardInput): Promise<VersionRow> =>
    repo.transaction(async (tx) => {
      const board = await lockBoard(tx, caller, storyboardId, "publish_version", "update");
      // Refused before anything is written. The board is locked, so no frame arrives or leaves.
      const [any] = await tx.select({ id: storyboardFrames.id }).from(storyboardFrames).where(liveFramesOf(storyboardId)).limit(1);
      if (!any) throw emptyBoard();
      const [latest] = await tx
        .select({ number: storyboardVersions.versionNumber })
        .from(storyboardVersions)
        .where(eq(storyboardVersions.storyboardId, storyboardId))
        .orderBy(desc(storyboardVersions.versionNumber))
        .limit(1);
      const [version] = await tx
        .insert(storyboardVersions)
        .values({
          id: generateId(),
          workspaceId: tx.workspaceId,
          storyboardId,
          versionNumber: (latest?.number ?? 0) + 1,
          title: board.title,
          aspectRatio: board.aspectRatio,
          label,
          publishedById: caller.audit.actorUserId,
        })
        .returning();
      const supersededRequestIds = await replaceStoryboardVersions(tx, version!, caller.audit);
      // Locked by ascending id, then numbered in the board's order.
      const frames = await tx.select().from(storyboardFrames).where(liveFramesOf(storyboardId)).orderBy(asc(textId(storyboardFrames.id))).for("share");
      const ordered = [...frames].sort((a, b) => (a.position === b.position ? (a.id < b.id ? -1 : 1) : a.position < b.position ? -1 : 1));
      await tx.insert(storyboardVersionFrames).values(
        ordered.map(({ id, shotNumber, caption, durationMs, imageId, scriptId, scriptBlockId, taskId, deliverableId }, ordinal) => ({
          workspaceId: tx.workspaceId, storyboardId, storyboardVersionId: version!.id, frameId: id, ordinal,
          shotNumber, caption, durationMs, imageId, scriptId, scriptBlockId, taskId, deliverableId,
        })),
      );
      const [fresh] = await tx.select({ rowVersion: storyboards.rowVersion }).from(storyboards).where(eq(storyboards.id, storyboardId));
      await tx.updateVersioned(storyboards, {
        id: storyboardId,
        expectedRowVersion: fresh!.rowVersion,
        set: { currentVersionId: version!.id, status: "draft", updatedAt: new Date() },
      });
      const metadata = { versionId: version!.id, versionNumber: version!.versionNumber };
      await writeAudit(tx, caller, "storyboard.version_published", storyboardId, metadata);
      await appendEvent(tx, {
        type: "storyboard.version_published",
        aggregate: { id: version!.id, seq: 0 },
        actor: eventActorOf(caller.audit),
        payload: { storyboardId, projectId: board.projectId, ...metadata, supersededRequestIds },
      });
      return version!;
    }),

  /**
   * One of the client's two switches on a version, on the copy its maker saw. Hiding is refused
   * while the client is being asked.
   */
  setVersionSwitch: (
    repo: ScopedRepository,
    caller: StoryboardCaller,
    versionId: string,
    change: { readonly action: "set_client_visible" | "set_download_access"; readonly value: boolean; readonly expectedRowVersion: number },
  ): Promise<VersionRow> =>
    repo.transaction(async (tx) => {
      const { storyboard, version, request } = await lockSubject(tx, { kind: "storyboard_version", versionId }).catch((error: unknown) => {
        throw error instanceof ReviewNotFoundError ? storyboardVersionGone() : error;
      });
      const policy = await loadPolicyContext(tx, caller.actor, { storyboardVersionIds: [versionId] });
      assertAllowed(authorize(policy, { kind: "storyboard_version", id: versionId }, change.action));
      assertFresh("storyboard_version", version, change.expectedRowVersion, ({ id, rowVersion }) => ({ id, rowVersion }));
      const column = change.action === "set_client_visible" ? "isClientVisible" : "clientDownloadEnabled";
      if (change.action === "set_client_visible" && !change.value && request?.stage === "client") {
        throw new ApiHttpError(409, REVIEW_OPEN_CODE, REVIEW_OPEN_REASON);
      }
      if (version[column] === change.value) return version;
      const updated = await tx.updateVersioned(storyboardVersions, { id: versionId, expectedRowVersion: change.expectedRowVersion, set: { [column]: change.value } });
      await writeAudit(tx, caller, "storyboard.visibility_changed", storyboard.id, { versionId, [column]: change.value });
      return updated;
    }),
  /**
   * Asks the worker for a PDF. The caller has been allowed the version for this audience.
   * A guest has no user: their export belongs to the session of their link instead.
   */
  requestExport: (
    repo: ScopedRepository,
    caller: ExportCaller,
    input: { storyboardId: string; versionId: string; layout: number; audience: StoryboardExportAudience },
  ) =>
    repo.transaction(async (tx) => {
      const { storyboardId, versionId, layout, audience } = input;
      const { actorUserId } = caller.audit;
      const { guest } = caller;
      if (guest) {
        // Before the board, as the lock order has it: the row below points at both.
        await tx.select({ id: shareLinks.id }).from(shareLinks).where(eq(shareLinks.id, guest.shareLinkId)).for("key share");
        await tx.select({ id: guestSessions.id }).from(guestSessions).where(eq(guestSessions.id, guest.sessionId)).for("key share");
      }
      // One at a time per board, so two requests cannot both take the last place.
      await tx.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.id, storyboardId)).for("no key update");
      const waiting = await tx
        .select({ id: storyboardExports.id })
        .from(storyboardExports)
        .where(
          and(
            eq(storyboardExports.storyboardId, storyboardId),
            guest ? eq(storyboardExports.shareLinkId, guest.shareLinkId) : eq(storyboardExports.requestedById, actorUserId!),
            eq(storyboardExports.status, "pending"),
            gt(storyboardExports.expiresAt, new Date()),
          ),
        );
      if (waiting.length >= STORYBOARD_EXPORT_PENDING_MAX) {
        throw new ApiHttpError(429, "STORYBOARD_EXPORT_PENDING", "Wait for the PDFs you asked for to be made first.");
      }
      const [row] = await tx
        .insert(storyboardExports)
        .values({
          id: generateId(),
          workspaceId: tx.workspaceId,
          storyboardId,
          storyboardVersionId: versionId,
          audience,
          layout,
          requestedById: actorUserId,
          shareLinkId: guest?.shareLinkId ?? null,
          guestSessionId: guest?.sessionId ?? null,
          expiresAt: new Date(Date.now() + STORYBOARD_EXPORT_HOURS * 3_600_000),
        })
        .returning();
      await writeAuditLog(tx, {
        ...caller.audit,
        workspaceId: tx.workspaceId,
        action: "storyboard.exported",
        targetType: "storyboard",
        targetId: storyboardId,
        metadata: { versionId, exportId: row!.id, audience, format: "pdf", ...(guest ? { shareLinkId: guest.shareLinkId } : {}) },
      });
      await appendEvent(tx, {
        type: "storyboard.export_requested",
        aggregate: { id: storyboardId, seq: 0 },
        actor: eventActorOf(caller.audit),
        payload: { workspaceId: tx.workspaceId, exportId: row!.id },
      });
      return row!;
    }),

  /** The audit row of a shot list taken out as a file. */
  noteShotList: (repo: ScopedRepository, caller: StoryboardCaller, storyboardId: string) =>
    repo.transaction((tx) => writeAudit(tx, caller, "storyboard.exported", storyboardId, { format: "csv" })),
};
