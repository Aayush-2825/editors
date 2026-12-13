import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { createRepository, eq, videoVersions, type Database } from "@repo/db";
import type { StorageClient } from "@repo/storage";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { probeVideoMetadata, transcodeToHlsAndAssets } from "./transcode.js";

export const VIDEO_TRANSCODE_QUEUE_NAME = "video-transcode" as const;

export interface VideoTranscodeJobPayload {
  workspaceId: string;
  assetId: string;
  versionId: string;
  originalObjectKey: string;
  previewPrefix: string;
}

export interface CreateVideoWorkerOptions {
  connection: ConnectionOptions;
  db: Database;
  storage: StorageClient;
  tmpRootDir: string;
  concurrency?: number;
}

export function createVideoTranscodeProcessor(deps: {
  db: Database;
  storage: StorageClient;
  tmpRootDir: string;
}) {
  return async function processVideoJob(
    job: Pick<Job<VideoTranscodeJobPayload>, "id" | "data">,
  ) {
    const { workspaceId, versionId, originalObjectKey, previewPrefix } = job.data;
    const workDir = path.join(deps.tmpRootDir, `${versionId}-${job.id ?? "run"}`);
    const inputPath = path.join(workDir, "input.mp4");
    const outDir = path.join(workDir, "out");

    const repo = createRepository(deps.db).systemScope(workspaceId, "video transcode");

    await mkdir(workDir, { recursive: true });
    await repo
      .update(videoVersions)
      .set({ transcodeStatus: "processing", updatedAt: new Date() })
      .where(eq(videoVersions.id, versionId));

    try {
      await deps.storage.getObjectToFile(originalObjectKey, inputPath);
      const metadata = await probeVideoMetadata(inputPath);
      const outputs = await transcodeToHlsAndAssets(inputPath, outDir, metadata);

      for (const file of outputs.files) {
        await deps.storage.putObjectFromFile(
          `${previewPrefix}/${file.relativeKey}`,
          file.localPath,
          file.contentType,
        );
      }

      await repo
        .update(videoVersions)
        .set({
          transcodeStatus: "ready",
          transcodeError: null,
          hlsMasterKey: `${previewPrefix}/master.m3u8`,
          posterKey: `${previewPrefix}/poster.jpg`,
          vttSpriteKey: `${previewPrefix}/sprites.vtt`,
          durationMs: metadata.durationMs,
          fps: metadata.fps,
          width: metadata.width,
          height: metadata.height,
          updatedAt: new Date(),
        })
        .where(eq(videoVersions.id, versionId));

      return {
        workspaceId,
        versionId,
        fileCount: outputs.files.length,
        durationMs: metadata.durationMs,
      };
    } catch (err) {
      await repo
        .update(videoVersions)
        .set({
          transcodeStatus: "failed",
          transcodeError: err instanceof Error ? err.message : String(err),
          updatedAt: new Date(),
        })
        .where(eq(videoVersions.id, versionId));
      throw err;
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}

export function createVideoTranscodeWorker(options: CreateVideoWorkerOptions) {
  const processor = createVideoTranscodeProcessor({
    db: options.db,
    storage: options.storage,
    tmpRootDir: options.tmpRootDir,
  });

  return new Worker<VideoTranscodeJobPayload>(
    VIDEO_TRANSCODE_QUEUE_NAME,
    async (job) => processor(job),
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 1,
    },
  );
}
