/**
 * The purge (HUB-PLAN §6, FH §10): rows past `purge_after`, their objects first
 * and then the row. One transaction reads what is due, the objects go with no
 * lock held, and a second one reads again and deletes the row. A restore refuses
 * an item past `purge_after`, so none can bring it back in between. If the
 * objects cannot be deleted the row stays and the next run tries again.
 *
 * A frame image nobody finished is the exception: an upload of it can still be
 * completed, so its row stays locked while its objects go.
 *
 * Which keys may be deleted is the caller's: this hands over what the rows hold.
 */
import {
  and,
  asc,
  textId,
  deliverables,
  desc,
  editorLedgerEntries,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  or,
  projectContainers,
  projectFileMedia,
  projectFiles,
  projects,
  rawFolders,
  reviewRequests,
  scripts,
  shareLinks,
  storyboardExports,
  storyboardFrames,
  storyboardImages,
  storyboards,
  canvases,
  canvasShapes,
  versions,
  writeAuditLog,
  type ScopedRepository,
} from "@repo/db";
import { buildStoryboardExportKey, buildStoryboardImageKeys } from "@repo/storage";

export interface PurgedMedia {
  /** Uploaded originals. */
  readonly originals: (string | null)[];
  /** Derived keys as the rows hold them. */
  readonly derived: (string | null)[];
  /** Versions and project files, whose whole derived folder goes. */
  readonly ids: string[];
}

export type DeleteMedia = (media: PurgedMedia) => Promise<void>;

export interface PurgeResult {
  purged: number;
  failed: number;
}

/** One item as read under its locks: what would go from storage, and how its rows go. */
interface Due {
  readonly media: PurgedMedia;
  readonly remove: () => Promise<void>;
}

/** Nothing is named now that was not already deleted. */
function covers(deleted: PurgedMedia, now: PurgedMedia): boolean {
  return (["originals", "derived", "ids"] as const).every((part) => {
    const gone = new Set<string | null>(deleted[part]);
    return now[part].every((key) => key === null || gone.has(key));
  });
}

type VersionRow = typeof versions.$inferSelect;
type FileRow = typeof projectFiles.$inferSelect;

async function mediaOf(tx: ScopedRepository, cut: readonly VersionRow[], files: readonly FileRow[]): Promise<PurgedMedia> {
  const previews = await tx
    .select()
    .from(projectFileMedia)
    .where(inArray(projectFileMedia.projectFileId, files.map((file) => file.id)));
  return {
    originals: [...cut.map((row) => row.originalKey), ...files.map((row) => row.objectKey)],
    derived: [
      ...cut.flatMap((row) => [row.hlsMasterKey, row.posterKey, row.vttSpriteKey]),
      ...previews.flatMap((row) => [row.posterKey, row.proxyKey]),
    ],
    ids: [...cut, ...files].map((row) => row.id),
  };
}

const purged = (tx: ScopedRepository, targetType: string, targetId: string, projectId: string | null) =>
  writeAuditLog(tx, {
    workspaceId: tx.workspaceId,
    actorUserId: null,
    action: "media.purged",
    targetType,
    targetId,
    metadata: { projectId, actor: { kind: "system", id: "media_purge" } },
  });

/** Money and decisions are never purged; a delete refuses them, so this is the second lock on that door. */
async function hasHistory(tx: ScopedRepository, deliverableIds: readonly string[], projectId?: string): Promise<boolean> {
  const [paid] = await tx
    .select({ id: editorLedgerEntries.id })
    .from(editorLedgerEntries)
    .where(inArray(editorLedgerEntries.deliverableId, [...deliverableIds]))
    .limit(1);
  const [reviewed] = await tx
    .select({ id: reviewRequests.id })
    .from(reviewRequests)
    // A project's own requests, whatever they are about: a script's names no deliverable.
    .where(projectId === undefined ? inArray(reviewRequests.deliverableId, [...deliverableIds]) : eq(reviewRequests.projectId, projectId))
    .limit(1);
  return Boolean(paid ?? reviewed);
}

async function dueProject(tx: ScopedRepository, id: string, due: Date): Promise<Due | null> {
  const [project] = await tx.select().from(projects).where(and(eq(projects.id, id), lte(projects.purgeAfter, due))).for("update");
  if (!project) return null;
  // projects → share_links → deliverables: the links the cascade takes are locked in that order first.
  const videos = await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.projectId, id)).orderBy(asc(deliverables.id));
  const deliverableIds = videos.map((row) => row.id);
  await tx
    .select({ id: shareLinks.id })
    .from(shareLinks)
    .where(
      or(
        eq(shareLinks.projectId, id),
        inArray(shareLinks.deliverableId, deliverableIds),
        inArray(shareLinks.scriptId, tx.select({ id: scripts.id }).from(scripts).where(eq(scripts.projectId, id))),
        inArray(shareLinks.storyboardId, tx.select({ id: storyboards.id }).from(storyboards).where(eq(storyboards.projectId, id))),
        inArray(shareLinks.canvasId, tx.select({ id: canvases.id }).from(canvases).where(eq(canvases.projectId, id))),
      ),
    )
    .orderBy(asc(shareLinks.id))
    .for("update");
  await tx.select({ id: deliverables.id }).from(deliverables).where(eq(deliverables.projectId, id)).orderBy(asc(deliverables.id)).for("update");
  if (await hasHistory(tx, deliverableIds, id)) throw new Error("has review or payment history");
  const cut = await tx.select().from(versions).where(inArray(versions.deliverableId, deliverableIds));
  const files = await tx.select().from(projectFiles).where(eq(projectFiles.projectId, id));
  const pictures = await tx
    .select({ id: storyboardImages.id, storyboardId: storyboardImages.storyboardId, original: storyboardImages.originalObjectKey })
    .from(storyboardImages)
    .innerJoin(storyboards, eq(storyboards.id, storyboardImages.storyboardId))
    .where(eq(storyboards.projectId, id));
  const exported = await tx
    .select({ id: storyboardExports.id, storyboardId: storyboardExports.storyboardId })
    .from(storyboardExports)
    .innerJoin(storyboards, eq(storyboards.id, storyboardExports.storyboardId))
    .where(eq(storyboards.projectId, id));
  const media = await mediaOf(tx, cut, files);
  // Exact keys, each checked against the workspace's own root like an original.
  const pictureKeys = pictures.flatMap((row) => {
    const { display, thumb } = buildStoryboardImageKeys(tx.workspaceId, row.storyboardId, row.id);
    return [row.original, display, thumb];
  });
  pictureKeys.push(...exported.map((row) => buildStoryboardExportKey(tx.workspaceId, row.storyboardId, row.id)));
  return {
    media: { ...media, originals: [...media.originals, ...pictureKeys] },
    remove: async () => {
      await tx.delete(projects).where(eq(projects.id, id));
      await purged(tx, "project", id, id);
    },
  };
}

/** share_links → deliverables → versions (B6-PLAN §4). */
async function dueVideo(tx: ScopedRepository, id: string, due: Date): Promise<Due | null> {
  await tx.select({ id: shareLinks.id }).from(shareLinks).where(eq(shareLinks.deliverableId, id)).orderBy(asc(shareLinks.id)).for("update");
  const [video] = await tx.select().from(deliverables).where(and(eq(deliverables.id, id), lte(deliverables.purgeAfter, due))).for("update");
  if (!video) return null;
  if (await hasHistory(tx, [id])) throw new Error("has review or payment history");
  const cut = await tx.select().from(versions).where(eq(versions.deliverableId, id)).orderBy(asc(versions.id)).for("update");
  return {
    media: await mediaOf(tx, cut, []),
    remove: async () => {
      await tx.delete(deliverables).where(eq(deliverables.id, id));
      await purged(tx, "video_asset", id, video.projectId);
    },
  };
}

async function dueVersion(tx: ScopedRepository, id: string, deliverableId: string, due: Date): Promise<Due | null> {
  const [video] = await tx.select().from(deliverables).where(eq(deliverables.id, deliverableId)).for("update");
  if (!video) return null;
  const [version] = await tx.select().from(versions).where(and(eq(versions.id, id), lte(versions.purgeAfter, due))).for("update");
  if (!version) return null;
  // This version's own reviews: the video's others do not keep it.
  const [reviewed] = await tx.select({ id: reviewRequests.id }).from(reviewRequests).where(eq(reviewRequests.versionId, id)).limit(1);
  if (reviewed) throw new Error("has review history");
  return {
    media: await mediaOf(tx, [version], []),
    remove: async () => {
      if (video.currentVersionId === id) await tx.update(deliverables).set({ currentVersionId: null }).where(eq(deliverables.id, video.id));
      await tx.delete(versions).where(eq(versions.id, id));
      await purged(tx, "video_version", id, video.projectId);
    },
  };
}

/** One deletion of raw footage: project (share) → folders → files; files leave first, folders from the deepest up (FH §10). */
async function dueRaw(tx: ScopedRepository, projectId: string, deletionId: string, due: Date): Promise<Due | null> {
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("share");
  const folders = await tx
    .select({ id: rawFolders.id, depth: rawFolders.depth })
    .from(rawFolders)
    .where(and(eq(rawFolders.projectId, projectId), eq(rawFolders.deletionId, deletionId), lte(rawFolders.purgeAfter, due)))
    .orderBy(asc(rawFolders.id))
    .for("update");
  const files = await tx
    .select()
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.deletionId, deletionId), lte(projectFiles.purgeAfter, due)))
    .orderBy(asc(projectFiles.id))
    .for("update");
  if (folders.length + files.length === 0) return null;
  return {
    media: await mediaOf(tx, [], files),
    remove: async () => {
      if (files.length > 0) await tx.delete(projectFiles).where(inArray(projectFiles.id, files.map((file) => file.id)));
      for (const folder of [...folders].sort((a, b) => b.depth - a.depth)) await tx.delete(rawFolders).where(eq(rawFolders.id, folder.id));
      await purged(tx, folders.length > 0 ? "raw_folder" : "project_file", deletionId, projectId);
    },
  };
}

/** A container goes once nothing names it: a deleted project that was filed there is purged first. */
async function purgeContainer(tx: ScopedRepository, id: string, due: Date): Promise<boolean> {
  const [box] = await tx.select({ id: projectContainers.id }).from(projectContainers).where(and(eq(projectContainers.id, id), lte(projectContainers.purgeAfter, due))).for("update");
  if (!box) return false;
  const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.containerId, id)).limit(1);
  const [child] = await tx.select({ id: projectContainers.id }).from(projectContainers).where(eq(projectContainers.parentId, id)).limit(1);
  if (project ?? child) return false;
  await tx.delete(projectContainers).where(eq(projectContainers.id, id));
  await purged(tx, "project_container", id, null);
  return true;
}

/** How long an upload that never finished keeps its row, and its place in the quota. */
const ABANDONED_UPLOAD_MS = 24 * 60 * 60_000;

/** A frame image nobody finished and no frame shows. Only these: a `ready` one is stored work. */
async function purgeImage(tx: ScopedRepository, id: string, deleteMedia: DeleteMedia): Promise<boolean> {
  const [image] = await tx.select().from(storyboardImages).where(and(eq(storyboardImages.id, id), not(eq(storyboardImages.status, "ready")))).for("update");
  if (!image) return false;
  const [shown] = await tx.select({ id: storyboardFrames.id }).from(storyboardFrames).where(eq(storyboardFrames.imageId, id)).limit(1);
  if (shown) return false;
  // The renditions too: a job that died between them left one the row does not name.
  const { display, thumb } = buildStoryboardImageKeys(tx.workspaceId, image.storyboardId, id);
  await deleteMedia({ originals: [image.originalObjectKey, display, thumb], derived: [], ids: [] });
  await tx.delete(storyboardImages).where(eq(storyboardImages.id, id));
  return true;
}

/** A PDF past its day: the file and its row. */
async function dueExport(tx: ScopedRepository, id: string, now: Date): Promise<Due | null> {
  const [row] = await tx.select().from(storyboardExports).where(and(eq(storyboardExports.id, id), lte(storyboardExports.expiresAt, now))).for("update");
  if (!row) return null;
  return {
    // By its fixed key, so that a file an unfinished attempt left goes too.
    media: { originals: [buildStoryboardExportKey(tx.workspaceId, row.storyboardId, row.id)], derived: [], ids: [] },
    remove: async () => void (await tx.delete(storyboardExports).where(eq(storyboardExports.id, id))),
  };
}

/**
 * How far past `purge_after` an item is taken: the restore judges the date by the
 * API's clock and this by the worker's, so the two may differ by this much.
 */
const CLOCK_GRACE_MS = 60 * 60_000;

/** How long a removed drawing is kept for undo (OV-API-SPEC §3). */
const DELETED_SHAPE_MS = 30 * 24 * 60 * 60_000;

/** Holds the canvas, then the rows in ascending id (MASTER §5), so that a restore comes wholly before or after. */
async function purgeShapes(tx: ScopedRepository, canvasId: string, before: Date): Promise<boolean> {
  await tx.select({ id: canvases.id }).from(canvases).where(eq(canvases.id, canvasId)).for("share");
  const old = and(eq(canvasShapes.canvasId, canvasId), lte(canvasShapes.deletedAt, before));
  const rows = await tx.select({ id: canvasShapes.id }).from(canvasShapes).where(old).orderBy(asc(textId(canvasShapes.id))).for("update");
  if (rows.length === 0) return false;
  await tx.delete(canvasShapes).where(old);
  return true;
}

/** Everything of this workspace that is due. One failure is counted and the rest goes on. */
export async function purgeWorkspace(repo: ScopedRepository, deleteMedia: DeleteMedia, now = new Date()): Promise<PurgeResult> {
  const result: PurgeResult = { purged: 0, failed: 0 };
  const due = new Date(now.getTime() - CLOCK_GRACE_MS);
  const run = async (what: string, purge: () => Promise<boolean>) => {
    try {
      if (await purge()) result.purged++;
    } catch (err) {
      result.failed++;
      console.error(`[purge] ${what} kept for the next run: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  /** Read, let go, delete the objects, read again, delete the rows. */
  const unlocked = (what: string, read: (tx: ScopedRepository) => Promise<Due | null>) =>
    run(what, async () => {
      const media = await repo.transaction(async (tx) => (await read(tx))?.media);
      if (!media) return false;
      await deleteMedia(media);
      return repo.transaction(async (tx) => {
        const item = await read(tx);
        // Something wrote an object meanwhile: the row stays and the next run takes both.
        if (!item || !covers(media, item.media)) return false;
        await item.remove();
        return true;
      });
    });

  const oldProjects = await repo.select({ id: projects.id }).from(projects).where(lte(projects.purgeAfter, due));
  for (const { id } of oldProjects) await unlocked(`project ${id}`, (tx) => dueProject(tx, id, due));

  const oldVideos = await repo.select({ id: deliverables.id }).from(deliverables).where(lte(deliverables.purgeAfter, due));
  for (const { id } of oldVideos) await unlocked(`video ${id}`, (tx) => dueVideo(tx, id, due));

  // Those of a deleted video leave with it.
  const oldVersions = await repo
    .select({ id: versions.id, deliverableId: versions.deliverableId })
    .from(versions)
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .where(and(lte(versions.purgeAfter, due), isNull(deliverables.deletedAt)));
  for (const row of oldVersions) await unlocked(`version ${row.id}`, (tx) => dueVersion(tx, row.id, row.deliverableId, due));

  const raw = new Map<string, { projectId: string; deletionId: string }>();
  for (const table of [rawFolders, projectFiles]) {
    const rows = await repo
      .select({ projectId: table.projectId, deletionId: table.deletionId })
      .from(table)
      .where(and(isNotNull(table.deletionId), lte(table.purgeAfter, due)));
    for (const row of rows) raw.set(row.deletionId!, { projectId: row.projectId, deletionId: row.deletionId! });
  }
  for (const { projectId, deletionId } of raw.values()) {
    await unlocked(`raw deletion ${deletionId}`, (tx) => dueRaw(tx, projectId, deletionId, due));
  }

  const abandoned = await repo
    .select({ id: storyboardImages.id })
    .from(storyboardImages)
    .where(and(not(eq(storyboardImages.status, "ready")), lte(storyboardImages.createdAt, new Date(now.getTime() - ABANDONED_UPLOAD_MS))));
  for (const { id } of abandoned) await run(`frame image ${id}`, () => repo.transaction((tx) => purgeImage(tx, id, deleteMedia)));

  const expired = await repo.select({ id: storyboardExports.id }).from(storyboardExports).where(lte(storyboardExports.expiresAt, now));
  for (const { id } of expired) await unlocked(`storyboard export ${id}`, (tx) => dueExport(tx, id, now));

  const oldShapes = await repo
    .selectDistinct({ canvasId: canvasShapes.canvasId })
    .from(canvasShapes)
    .where(lte(canvasShapes.deletedAt, new Date(due.getTime() - DELETED_SHAPE_MS)));
  for (const { canvasId } of oldShapes) await run(`drawings of canvas ${canvasId}`, () => repo.transaction((tx) => purgeShapes(tx, canvasId, new Date(due.getTime() - DELETED_SHAPE_MS))));

  const oldContainers = await repo
    .select({ id: projectContainers.id })
    .from(projectContainers)
    .where(lte(projectContainers.purgeAfter, due))
    .orderBy(desc(projectContainers.depth));
  for (const { id } of oldContainers) await run(`container ${id}`, () => repo.transaction((tx) => purgeContainer(tx, id, due)));

  return result;
}
