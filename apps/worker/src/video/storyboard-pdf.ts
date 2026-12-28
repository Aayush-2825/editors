/**
 * A PDF of one published version of a board (STORYBOARDS-PLAN §6.2), from the outbox event
 * `storyboard.export_requested`. It is made from what was published, so it carries no notes;
 * the client's also names no script, task or video.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { authorize, loadActor, loadPolicyContext } from "@repo/authz";
import {
  and,
  asc,
  createRepository,
  deliverables,
  eq,
  inArray,
  isNull,
  scripts,
  storyboardExports,
  storyboardImages,
  storyboardVersionFrames,
  storyboardVersions,
  tasks,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { STORYBOARD_EXPORT_QUEUE } from "@repo/events";
import { buildStoryboardExportKey, isWorkspaceObjectKey, type StorageClient } from "@repo/storage";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import PDFDocument from "pdfkit";
import sharp from "sharp";

export interface StoryboardExportJobPayload {
  workspaceId: string;
  exportId: string;
}

export interface PdfFrame {
  readonly shotNumber: string;
  readonly caption: string;
  readonly durationMs: number | null;
  /** A JPEG on disk, or null for a frame without a picture. */
  readonly imagePath: string | null;
  /** Names of what the frame is linked to; empty for a client. */
  readonly links: readonly string[];
}

const GRID = { 1: { columns: 1, rows: 1 }, 4: { columns: 2, rows: 2 }, 6: { columns: 2, rows: 3 } } as const;
const MARGIN = 36;
const GAP = 14;
const TEXT_HEIGHT = 64;
const HEADER_HEIGHT = 24;

export async function writeStoryboardPdf(outPath: string, input: { title: string; versionNumber: number; layout: 1 | 4 | 6; frames: readonly PdfFrame[] }): Promise<void> {
  const { columns, rows } = GRID[input.layout];
  const doc = new PDFDocument({ size: "A4", layout: input.layout === 6 ? "portrait" : "landscape", margin: MARGIN, autoFirstPage: false });
  const written = pipeline(doc, createWriteStream(outPath));
  const perPage = columns * rows;
  input.frames.forEach((frame, index) => {
    if (index % perPage === 0) {
      doc.addPage();
      doc.fontSize(11).fillColor("#000").text(`${input.title} - v${input.versionNumber}`, MARGIN, MARGIN, { lineBreak: false, ellipsis: true, width: doc.page.width - 2 * MARGIN });
    }
    const width = (doc.page.width - 2 * MARGIN - GAP * (columns - 1)) / columns;
    const height = (doc.page.height - 2 * MARGIN - HEADER_HEIGHT - GAP * (rows - 1)) / rows;
    const x = MARGIN + (index % columns) * (width + GAP);
    const y = MARGIN + HEADER_HEIGHT + Math.floor((index % perPage) / columns) * (height + GAP);
    const picture = height - TEXT_HEIGHT;
    doc.rect(x, y, width, picture).lineWidth(0.5).stroke("#999");
    if (frame.imagePath) doc.image(frame.imagePath, x, y, { fit: [width, picture], align: "center", valign: "center" });
    const heading = [frame.shotNumber && `Shot ${frame.shotNumber}`, frame.durationMs !== null && `${frame.durationMs / 1000}s`].filter(Boolean).join("  ");
    doc.fontSize(9).fillColor("#000").text(heading || `Frame ${index + 1}`, x, y + picture + 4, { width, lineBreak: false, ellipsis: true });
    const under = [frame.caption, frame.links.join(" / ")].filter(Boolean).join("\n");
    if (under) doc.fontSize(9).fillColor("#333").text(under, x, y + picture + 16, { width, height: TEXT_HEIGHT - 18, ellipsis: true });
  });
  doc.end();
  await written;
}

/**
 * Names of what the frames are linked to, for the team's export only, and only what whoever
 * asked may open now. The client's export, and one nobody is left to answer for, name nothing.
 */
async function linkNames(
  repo: ScopedRepository,
  wanted: typeof storyboardExports.$inferSelect,
  refs: { scriptIds: string[]; taskIds: string[]; deliverableIds: string[] },
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (wanted.audience !== "internal" || !wanted.requestedById) return names;
  const actor = await loadActor(repo, { userId: wanted.requestedById });
  if (actor?.kind !== "member") return names;
  const policy = await loadPolicyContext(repo, actor, refs);
  const add = (kind: "script" | "task" | "deliverable", label: string, rows: readonly { id: string; name: string }[]) => {
    for (const { id, name } of rows) if (authorize(policy, { kind, id }, "view").allow) names.set(id, `${label}: ${name}`);
  };
  const { scriptIds, taskIds, deliverableIds } = refs;
  if (scriptIds.length > 0) add("script", "Script", await repo.select({ id: scripts.id, name: scripts.title }).from(scripts).where(and(inArray(scripts.id, scriptIds), isNull(scripts.deletedAt))));
  if (taskIds.length > 0) add("task", "Task", await repo.select({ id: tasks.id, name: tasks.title }).from(tasks).where(inArray(tasks.id, taskIds)));
  if (deliverableIds.length > 0)
    add("deliverable", "Video", await repo.select({ id: deliverables.id, name: deliverables.name }).from(deliverables).where(and(inArray(deliverables.id, deliverableIds), isNull(deliverables.deletedAt))));
  return names;
}

export function createStoryboardExportProcessor(deps: {
  db: Database;
  storage: Pick<StorageClient, "getObjectToFile" | "putObjectFromFile" | "deleteObjects">;
  tmpRootDir: string;
}) {
  return async (job: Pick<Job<StoryboardExportJobPayload>, "id" | "data" | "attemptsMade" | "opts">) => {
    const { workspaceId, exportId } = job.data;
    const repo = createRepository(deps.db).systemScope(workspaceId, "storyboard export");
    const [wanted] = await repo.select().from(storyboardExports).where(eq(storyboardExports.id, exportId)).limit(1);
    if (!wanted || wanted.status === "ready" || wanted.expiresAt <= new Date()) return { exportId, skipped: true as const };
    /**
     * Runs `work` with the row held, unless another delivery made it ready or it is gone. Both
     * deliveries of a job write one key, so whoever puts or removes it holds the row from before
     * the object until the status that goes with it is committed.
     */
    const unlessReady = (work: (settle: (set: Partial<typeof storyboardExports.$inferInsert>) => Promise<unknown>) => Promise<void>) =>
      repo.transaction(async (tx) => {
        const [now] = await tx.select({ status: storyboardExports.status }).from(storyboardExports).where(eq(storyboardExports.id, exportId)).for("no key update");
        if (!now || now.status === "ready") return;
        await work((set) => tx.update(storyboardExports).set(set).where(eq(storyboardExports.id, exportId)));
      });
    const workDir = path.join(deps.tmpRootDir, `export-${exportId}-${job.id ?? "run"}`);
    try {
      const [version] = await repo.select().from(storyboardVersions).where(eq(storyboardVersions.id, wanted.storyboardVersionId)).limit(1);
      if (!version) return { exportId, skipped: true as const };
      const frames = await repo
        .select()
        .from(storyboardVersionFrames)
        .where(eq(storyboardVersionFrames.storyboardVersionId, version.id))
        .orderBy(asc(storyboardVersionFrames.ordinal));
      const idsOf = (pick: (frame: (typeof frames)[number]) => string | null) => frames.map(pick).filter((value) => value !== null);
      const imageIds = idsOf((frame) => frame.imageId);
      const images = imageIds.length === 0 ? [] : await repo.select().from(storyboardImages).where(inArray(storyboardImages.id, imageIds));

      await mkdir(workDir, { recursive: true });
      const pictures = new Map<string, string>();
      for (const { id, displayObjectKey } of images) {
        if (!displayObjectKey || !isWorkspaceObjectKey(displayObjectKey, workspaceId)) continue;
        const downloaded = path.join(workDir, `${id}.webp`);
        const jpeg = path.join(workDir, `${id}.jpg`);
        await deps.storage.getObjectToFile(displayObjectKey, downloaded);
        // Read first: sharp keeps a file it was given by name open, and the folder is removed below.
        await sharp(await readFile(downloaded)).flatten({ background: "#fff" }).jpeg({ quality: 82 }).toFile(jpeg);
        pictures.set(id, jpeg);
      }

      const links = await linkNames(repo, wanted, {
        scriptIds: idsOf((frame) => frame.scriptId),
        taskIds: idsOf((frame) => frame.taskId),
        deliverableIds: idsOf((frame) => frame.deliverableId),
      });

      const file = path.join(workDir, "export.pdf");
      await writeStoryboardPdf(file, {
        title: version.title,
        versionNumber: version.versionNumber,
        layout: wanted.layout as 1 | 4 | 6,
        frames: frames.map((frame) => ({
          shotNumber: frame.shotNumber,
          caption: frame.caption,
          durationMs: frame.durationMs,
          imagePath: (frame.imageId && pictures.get(frame.imageId)) || null,
          links: [frame.scriptId, frame.taskId, frame.deliverableId].flatMap((linked) => (linked && links.get(linked)) || []),
        })),
      });
      const objectKey = buildStoryboardExportKey(workspaceId, wanted.storyboardId, exportId);
      await unlessReady(async (settle) => {
        await deps.storage.putObjectFromFile(objectKey, file, "application/pdf");
        await settle({ status: "ready", objectKey });
      });
      return { exportId };
    } catch (err) {
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
        // The upload may have landed and then failed; only a ready row would name it.
        let kept: unknown;
        await unlessReady(async (settle) => {
          await settle({ status: "failed" });
          await deps.storage.deleteObjects([buildStoryboardExportKey(workspaceId, wanted.storyboardId, exportId)]).catch((error: unknown) => (kept = error));
        });
        if (kept) throw kept;
      }
      throw err;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

export function createStoryboardExportWorker(options: { connection: ConnectionOptions; db: Database; storage: StorageClient; tmpRootDir: string }) {
  const { connection, ...deps } = options;
  return new Worker<StoryboardExportJobPayload>(STORYBOARD_EXPORT_QUEUE, createStoryboardExportProcessor(deps), { connection, concurrency: 1 });
}
