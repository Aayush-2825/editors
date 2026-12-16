import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { markVersionReady } from "@repo/commands";
import { createRepository, eq, versions, type Database } from "@repo/db";
import { SYSTEM_ACTOR, versionProcessingMachine, type VersionProcessingCommand } from "@repo/domain";
import type { StorageClient } from "@repo/storage";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { assertJobKeys } from "./media-policy.js";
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

type Repo = ReturnType<ReturnType<typeof createRepository>["systemScope"]>;

/**
 * Applies one §4.1 processing command as the system, under a row lock. Returns
 * false when the version is gone or the machine does not allow the command from
 * its current status (e.g. it was trashed while transcoding).
 */
async function moveProcessing(
  repo: Repo,
  versionId: string,
  command: VersionProcessingCommand,
  set: Partial<typeof versions.$inferInsert> = {},
): Promise<boolean> {
  return repo.transaction(async (tx) => {
    const [version] = await tx
      .select()
      .from(versions)
      .where(eq(versions.id, versionId))
      .limit(1)
      .for("update");
    if (!version) return false;
    const from = version.processingStatus;
    if (!versionProcessingMachine.allowedCommands(from, SYSTEM_ACTOR).includes(command)) {
      return false;
    }
    const { to } = versionProcessingMachine.transition({ from, command, actor: SYSTEM_ACTOR });
    await tx.updateVersioned(versions, {
      id: versionId,
      expectedRowVersion: version.rowVersion,
      set: { ...set, processingStatus: to, updatedAt: new Date() },
    });
    return true;
  });
}

/**
 * Moves a pending or failed version into `processing` in one locked transaction.
 * Returns false (job skipped) for a deleted or trashed version or one whose status
 * does not allow the move (for example `ready`). A version already `processing` returns
 * true: the API sets that status when the upload completes, so every normal job starts
 * from it. The lock therefore does not stop two jobs for one version from both encoding;
 * only the queue's `jobId = versionId` does (see the A7 notes in ROADMAP).
 */
async function startProcessing(repo: Repo, versionId: string): Promise<boolean> {
  return repo.transaction(async (tx) => {
    const [version] = await tx
      .select()
      .from(versions)
      .where(eq(versions.id, versionId))
      .limit(1)
      .for("update");
    if (!version || version.deletedAt) return false;
    const from = version.processingStatus;
    if (from === "processing") return true;
    const command: VersionProcessingCommand = from === "failed" ? "retry" : "start_processing";
    if (!versionProcessingMachine.allowedCommands(from, SYSTEM_ACTOR).includes(command)) return false;
    const { to } = versionProcessingMachine.transition({ from, command, actor: SYSTEM_ACTOR });
    await tx.updateVersioned(versions, {
      id: versionId,
      expectedRowVersion: version.rowVersion,
      set: { processingStatus: to, updatedAt: new Date() },
    });
    return true;
  });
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

    // The payload is queue data: prove it stays inside this workspace before any read, status change or
    // directory. A rejected job fails its version (if it is processing) and never touches storage.
    try {
      assertJobKeys(job.data);
    } catch (err) {
      await moveProcessing(repo, versionId, "mark_failed", {
        transcodeError: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }

    // A late job for a deleted, trashed or already finished version does nothing.
    if (!(await startProcessing(repo, versionId))) {
      return { workspaceId, versionId, skipped: true as const };
    }

    await mkdir(workDir, { recursive: true });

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

      // D7: current version, supersede and task recompute commit with `ready`.
      await markVersionReady(repo, {
        versionId,
        set: {
          transcodeError: null,
          hlsMasterKey: `${previewPrefix}/master.m3u8`,
          posterKey: `${previewPrefix}/poster.jpg`,
          vttSpriteKey: `${previewPrefix}/sprites.vtt`,
          fpsNum: metadata.fpsNum,
          fpsDen: metadata.fpsDen,
          durationFrames: Math.round(
            (metadata.durationMs * metadata.fpsNum) / (metadata.fpsDen * 1000),
          ),
          width: metadata.width,
          height: metadata.height,
        },
      });

      return {
        workspaceId,
        versionId,
        fileCount: outputs.files.length,
        durationMs: metadata.durationMs,
      };
    } catch (err) {
      await moveProcessing(repo, versionId, "mark_failed", {
        transcodeError: err instanceof Error ? err.message : String(err),
      });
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
