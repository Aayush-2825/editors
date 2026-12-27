/**
 * The purge (HUB-PLAN §6, FH §10): rows past `purge_after`, their objects first
 * and then the row, one deletion per transaction. The row stays locked while its
 * objects go, so a restore waits and then finds nothing; if the objects cannot
 * be deleted the transaction is rolled back and the next run tries again.
 *
 * Which keys may be deleted is the caller's: this hands over what the rows hold.
 */
import {
  and,
  asc,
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

async function purgeProject(tx: ScopedRepository, id: string, now: Date, deleteMedia: DeleteMedia): Promise<boolean> {
  const [project] = await tx.select().from(projects).where(and(eq(projects.id, id), lte(projects.purgeAfter, now))).for("update");
  if (!project) return false;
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
  await deleteMedia({ ...media, originals: [...media.originals, ...pictureKeys] });
  await tx.delete(projects).where(eq(projects.id, id));
  await purged(tx, "project", id, id);
  return true;
}

/** share_links → deliverables → versions (B6-PLAN §4). */
async function purgeVideo(tx: ScopedRepository, id: string, now: Date, deleteMedia: DeleteMedia): Promise<boolean> {
  await tx.select({ id: shareLinks.id }).from(shareLinks).where(eq(shareLinks.deliverableId, id)).orderBy(asc(shareLinks.id)).for("update");
  const [video] = await tx.select().from(deliverables).where(and(eq(deliverables.id, id), lte(deliverables.purgeAfter, now))).for("update");
  if (!video) return false;
  if (await hasHistory(tx, [id])) throw new Error("has review or payment history");
  const cut = await tx.select().from(versions).where(eq(versions.deliverableId, id)).orderBy(asc(versions.id)).for("update");
  await deleteMedia(await mediaOf(tx, cut, []));
  await tx.delete(deliverables).where(eq(deliverables.id, id));
  await purged(tx, "video_asset", id, video.projectId);
  return true;
}

async function purgeVersion(tx: ScopedRepository, id: string, deliverableId: string, now: Date, deleteMedia: DeleteMedia): Promise<boolean> {
  const [video] = await tx.select().from(deliverables).where(eq(deliverables.id, deliverableId)).for("update");
  if (!video) return false;
  const [version] = await tx.select().from(versions).where(and(eq(versions.id, id), lte(versions.purgeAfter, now))).for("update");
  if (!version) return false;
  // This version's own reviews: the video's others do not keep it.
  const [reviewed] = await tx.select({ id: reviewRequests.id }).from(reviewRequests).where(eq(reviewRequests.versionId, id)).limit(1);
  if (reviewed) throw new Error("has review history");
  await deleteMedia(await mediaOf(tx, [version], []));
  if (video.currentVersionId === id) await tx.update(deliverables).set({ currentVersionId: null }).where(eq(deliverables.id, video.id));
  await tx.delete(versions).where(eq(versions.id, id));
  await purged(tx, "video_version", id, video.projectId);
  return true;
}

/** One deletion of raw footage: project (share) → folders → files; files leave first, folders from the deepest up (FH §10). */
async function purgeRaw(tx: ScopedRepository, projectId: string, deletionId: string, now: Date, deleteMedia: DeleteMedia): Promise<boolean> {
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("share");
  const folders = await tx
    .select({ id: rawFolders.id, depth: rawFolders.depth })
    .from(rawFolders)
    .where(and(eq(rawFolders.projectId, projectId), eq(rawFolders.deletionId, deletionId), lte(rawFolders.purgeAfter, now)))
    .orderBy(asc(rawFolders.id))
    .for("update");
  const files = await tx
    .select()
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.deletionId, deletionId), lte(projectFiles.purgeAfter, now)))
    .orderBy(asc(projectFiles.id))
    .for("update");
  if (folders.length + files.length === 0) return false;
  await deleteMedia(await mediaOf(tx, [], files));
  if (files.length > 0) await tx.delete(projectFiles).where(inArray(projectFiles.id, files.map((file) => file.id)));
  for (const folder of [...folders].sort((a, b) => b.depth - a.depth)) await tx.delete(rawFolders).where(eq(rawFolders.id, folder.id));
  await purged(tx, folders.length > 0 ? "raw_folder" : "project_file", deletionId, projectId);
  return true;
}

/** A container goes once nothing names it: a deleted project that was filed there is purged first. */
async function purgeContainer(tx: ScopedRepository, id: string, now: Date): Promise<boolean> {
  const [box] = await tx.select({ id: projectContainers.id }).from(projectContainers).where(and(eq(projectContainers.id, id), lte(projectContainers.purgeAfter, now))).for("update");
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
async function purgeExport(tx: ScopedRepository, id: string, now: Date, deleteMedia: DeleteMedia): Promise<boolean> {
  const [row] = await tx.select().from(storyboardExports).where(and(eq(storyboardExports.id, id), lte(storyboardExports.expiresAt, now))).for("update");
  if (!row) return false;
  // By its fixed key, so that a file an unfinished attempt left goes too.
  await deleteMedia({ originals: [buildStoryboardExportKey(tx.workspaceId, row.storyboardId, row.id)], derived: [], ids: [] });
  await tx.delete(storyboardExports).where(eq(storyboardExports.id, id));
  return true;
}

/** Everything of this workspace that is due. One failure is counted and the rest goes on. */
export async function purgeWorkspace(repo: ScopedRepository, deleteMedia: DeleteMedia, now = new Date()): Promise<PurgeResult> {
  const result: PurgeResult = { purged: 0, failed: 0 };
  const run = async (what: string, purge: (tx: ScopedRepository) => Promise<boolean>) => {
    try {
      if (await repo.transaction(purge)) result.purged++;
    } catch (err) {
      result.failed++;
      console.error(`[purge] ${what} kept for the next run: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const oldProjects = await repo.select({ id: projects.id }).from(projects).where(lte(projects.purgeAfter, now));
  for (const { id } of oldProjects) await run(`project ${id}`, (tx) => purgeProject(tx, id, now, deleteMedia));

  const oldVideos = await repo.select({ id: deliverables.id }).from(deliverables).where(lte(deliverables.purgeAfter, now));
  for (const { id } of oldVideos) await run(`video ${id}`, (tx) => purgeVideo(tx, id, now, deleteMedia));

  // Those of a deleted video leave with it.
  const oldVersions = await repo
    .select({ id: versions.id, deliverableId: versions.deliverableId })
    .from(versions)
    .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
    .where(and(lte(versions.purgeAfter, now), isNull(deliverables.deletedAt)));
  for (const row of oldVersions) await run(`version ${row.id}`, (tx) => purgeVersion(tx, row.id, row.deliverableId, now, deleteMedia));

  const raw = new Map<string, { projectId: string; deletionId: string }>();
  for (const table of [rawFolders, projectFiles]) {
    const rows = await repo
      .select({ projectId: table.projectId, deletionId: table.deletionId })
      .from(table)
      .where(and(isNotNull(table.deletionId), lte(table.purgeAfter, now)));
    for (const row of rows) raw.set(row.deletionId!, { projectId: row.projectId, deletionId: row.deletionId! });
  }
  for (const { projectId, deletionId } of raw.values()) {
    await run(`raw deletion ${deletionId}`, (tx) => purgeRaw(tx, projectId, deletionId, now, deleteMedia));
  }

  const abandoned = await repo
    .select({ id: storyboardImages.id })
    .from(storyboardImages)
    .where(and(not(eq(storyboardImages.status, "ready")), lte(storyboardImages.createdAt, new Date(now.getTime() - ABANDONED_UPLOAD_MS))));
  for (const { id } of abandoned) await run(`frame image ${id}`, (tx) => purgeImage(tx, id, deleteMedia));

  const expired = await repo.select({ id: storyboardExports.id }).from(storyboardExports).where(lte(storyboardExports.expiresAt, now));
  for (const { id } of expired) await run(`storyboard export ${id}`, (tx) => purgeExport(tx, id, now, deleteMedia));

  const oldContainers = await repo
    .select({ id: projectContainers.id })
    .from(projectContainers)
    .where(lte(projectContainers.purgeAfter, now))
    .orderBy(desc(projectContainers.depth));
  for (const { id } of oldContainers) await run(`container ${id}`, (tx) => purgeContainer(tx, id, now));

  return result;
}
