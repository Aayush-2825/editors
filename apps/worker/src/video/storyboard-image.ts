/**
 * The renditions of a storyboard frame image (STORYBOARDS-PLAN §5.3), from the outbox event
 * `storyboard.image_uploaded`. The bytes are judged, never the declared type, and what is
 * shown carries no metadata of the upload: `sharp` writes none unless asked.
 */
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createRepository, eq, storyboardImages, type Database } from "@repo/db";
import { STORYBOARD_IMAGE_QUEUE } from "@repo/events";
import {
  STORYBOARD_IMAGE_DISPLAY_PX,
  STORYBOARD_IMAGE_MAX_BYTES,
  STORYBOARD_IMAGE_MAX_PIXELS,
  STORYBOARD_IMAGE_THUMB_PX,
} from "@repo/shared";
import { buildStoryboardImageKeys, isWorkspaceObjectKey, type StorageClient } from "@repo/storage";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import sharp from "sharp";

/** SVG and GIF are refused: what is not listed here is not decoded further. */
const FORMATS = new Set(["png", "jpeg", "webp"]);

export interface StoryboardImageJobPayload {
  workspaceId: string;
  imageId: string;
}

export class ImageRejectedError extends Error {}

/** Writes `display.webp` and `thumb.webp` of the file into `outDir`; throws `ImageRejectedError` for one not to be shown. */
export async function renderImage(inputPath: string, outDir: string) {
  if ((await stat(inputPath)).size > STORYBOARD_IMAGE_MAX_BYTES) throw new ImageRejectedError("The file is too large.");
  const open = () => sharp(inputPath, { limitInputPixels: STORYBOARD_IMAGE_MAX_PIXELS, failOn: "error" });
  const render = async (edge: number, name: string) =>
    open()
      .autoOrient()
      .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(path.join(outDir, name));
  try {
    const { format } = await open().metadata();
    if (!format || !FORMATS.has(format)) throw new ImageRejectedError("Not a PNG, JPEG or WebP image.");
    const display = await render(STORYBOARD_IMAGE_DISPLAY_PX, "display.webp");
    await render(STORYBOARD_IMAGE_THUMB_PX, "thumb.webp");
    return { width: display.width, height: display.height };
  } catch (err) {
    // Every way the decoder refuses a file is the file's fault; a full disk is not.
    if (err instanceof ImageRejectedError || (err as NodeJS.ErrnoException).code) throw err;
    throw new ImageRejectedError("The image could not be read.");
  }
}

export function createStoryboardImageProcessor(deps: {
  db: Database;
  storage: Pick<StorageClient, "getObjectToFile" | "putObjectFromFile" | "deleteObjects">;
  tmpRootDir: string;
}) {
  return async (job: Pick<Job<StoryboardImageJobPayload>, "id" | "data" | "attemptsMade" | "opts">) => {
    const { workspaceId, imageId } = job.data;
    const repo = createRepository(deps.db).systemScope(workspaceId, "storyboard image");
    const [image] = await repo.select().from(storyboardImages).where(eq(storyboardImages.id, imageId)).limit(1);
    if (!image || image.status === "ready") return { imageId, skipped: true as const };
    const keys = buildStoryboardImageKeys(workspaceId, image.storyboardId, imageId);
    /**
     * Runs `work` with the row held, unless another delivery made it ready or it is gone. Both
     * deliveries of a job write the same keys, so whoever puts or removes them holds the row from
     * before the first object until the status that goes with it is committed.
     */
    const unlessReady = (work: (settle: (set: Partial<typeof storyboardImages.$inferInsert>) => Promise<unknown>) => Promise<void>) =>
      repo.transaction(async (tx) => {
        const [now] = await tx.select({ status: storyboardImages.status }).from(storyboardImages).where(eq(storyboardImages.id, imageId)).for("no key update");
        if (!now || now.status === "ready") return;
        await work((set) => tx.update(storyboardImages).set(set).where(eq(storyboardImages.id, imageId)));
      });
    // A row that is not ready names no rendition, so one already written would have no owner.
    const fail = async () => {
      // The row says failed even when the store will not remove them.
      let kept: unknown;
      await unlessReady(async (settle) => {
        await settle({ status: "failed" });
        await deps.storage.deleteObjects([keys.display, keys.thumb]).catch((error: unknown) => (kept = error));
      });
      if (kept) throw kept;
    };
    const workDir = path.join(deps.tmpRootDir, `image-${imageId}-${job.id ?? "run"}`);
    const inputPath = path.join(workDir, "input");
    try {
      if (!isWorkspaceObjectKey(image.originalObjectKey, workspaceId)) throw new ImageRejectedError("The upload is not in this workspace.");
      await mkdir(workDir, { recursive: true });
      await deps.storage.getObjectToFile(image.originalObjectKey, inputPath);
      const size = await renderImage(inputPath, workDir);
      await unlessReady(async (settle) => {
        await deps.storage.putObjectFromFile(keys.display, path.join(workDir, "display.webp"), "image/webp");
        await deps.storage.putObjectFromFile(keys.thumb, path.join(workDir, "thumb.webp"), "image/webp");
        await settle({ ...size, status: "ready", displayObjectKey: keys.display, thumbObjectKey: keys.thumb });
      });
      return { imageId };
    } catch (err) {
      if (err instanceof ImageRejectedError) {
        await fail();
        return { imageId, rejected: true as const };
      }
      // The frame says it failed once no attempt is left.
      if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) await fail();
      throw err;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

export function createStoryboardImageWorker(options: { connection: ConnectionOptions; db: Database; storage: StorageClient; tmpRootDir: string }) {
  const { connection, ...deps } = options;
  return new Worker<StoryboardImageJobPayload>(STORYBOARD_IMAGE_QUEUE, createStoryboardImageProcessor(deps), { connection, concurrency: 1 });
}
