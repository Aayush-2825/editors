import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { appendEvent, eventActorOf, markVersionReady, SYSTEM_SOURCE } from "@repo/commands";
import { and, createRepository, deliverables, eq, versions, type Database } from "@repo/db";
import { SYSTEM_ACTOR, versionProcessingMachine, type VersionProcessingCommand } from "@repo/domain";
import type { StorageClient } from "@repo/storage";
import { DelayedError, UnrecoverableError, Worker, type ConnectionOptions, type Job } from "bullmq";
import { discardOutput, storeOutput } from "./derived-output.js";
import { assertJobKeys, MediaRejectedError } from "./media-policy.js";
import { untilStopped } from "./media-process.js";
import type { MediaSlot } from "./media-slot.js";
import { POSTER_FILE, probeVideoMetadata, transcodeToHlsAndAssets } from "./transcode.js";

export const VIDEO_TRANSCODE_QUEUE_NAME = "video-transcode" as const;

/** How long an encode holds its version; renewed every `TRANSCODE_HEARTBEAT_MS` while it runs. */
export const TRANSCODE_LEASE_MS = 2 * 60_000;
export const TRANSCODE_HEARTBEAT_MS = 30_000;
/** Encode starts before a version is failed for good (a job that keeps crashing the worker). */
export const MAX_TRANSCODE_ATTEMPTS = 5;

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
  /** Shared with the previews, which run FFmpeg in the same container. */
  slot?: MediaSlot;
  stopping?: AbortSignal;
}

type Repo = ReturnType<ReturnType<typeof createRepository>["systemScope"]>;

/**
 * Applies one §4.1 processing command as the system, under a row lock. Returns
 * false when the version is gone, another start has taken it over since `attempt`,
 * or the machine does not allow the command from its current status (e.g. it was
 * trashed while transcoding).
 */
async function moveProcessing(
  repo: Repo,
  versionId: string,
  command: VersionProcessingCommand,
  set: Partial<typeof versions.$inferInsert> = {},
  attempt?: number,
): Promise<boolean> {
  return repo.transaction(async (tx) => {
    const [version] = await tx
      .select()
      .from(versions)
      .where(eq(versions.id, versionId))
      .limit(1)
      .for("update");
    if (!version || (attempt !== undefined && version.transcodeAttempts !== attempt)) return false;
    const from = version.processingStatus;
    if (!versionProcessingMachine.allowedCommands(from, SYSTEM_ACTOR).includes(command)) {
      return false;
    }
    const { to } = versionProcessingMachine.transition({ from, command, actor: SYSTEM_ACTOR });
    const updated = await tx.updateVersioned(versions, {
      id: versionId,
      expectedRowVersion: version.rowVersion,
      set: { ...set, processingStatus: to, updatedAt: new Date() },
    });
    if (to === "failed") {
      // The previous version stays current and its review goes on (D7); the uploader is told (A8b).
      const [deliverable] = await tx
        .select({ projectId: deliverables.projectId, taskId: deliverables.taskId })
        .from(deliverables)
        .where(eq(deliverables.id, version.deliverableId))
        .limit(1);
      if (deliverable) {
        await appendEvent(tx, {
          type: "version.failed",
          aggregate: { id: updated.id, seq: updated.eventSeq },
          actor: eventActorOf(SYSTEM_SOURCE("transcode_failed")),
          payload: {
            versionId: updated.id,
            deliverableId: version.deliverableId,
            projectId: deliverable.projectId,
            taskId: deliverable.taskId,
            versionNumber: version.versionNumber,
            uploadedBy: version.uploadedBy,
          },
        });
      }
    }
    return true;
  });
}

type Start =
  /** `attempt` is this start's own number: it is no longer the version's once another took over. */
  | { readonly kind: "start"; readonly attempt: number }
  | { readonly kind: "skip" }
  | { readonly kind: "busy"; readonly until: Date }
  | { readonly kind: "exhausted"; readonly attempts: number };

/**
 * Claims the version's encode (A8) in one locked transaction, moving a pending
 * or failed version into `processing`. The API sets `processing` when the
 * upload completes, so most jobs start from it; the claim
 * (`transcode_claimed_until`, a lease the running encode renews) is what keeps
 * two jobs for one version (a replayed event after the first job was removed,
 * a stalled job rerun) from both encoding. An expired lease is a crashed
 * encode and is taken over. Each start counts; past `MAX_TRANSCODE_ATTEMPTS`
 * the version fails rather than crash the worker again.
 *
 * `skip` for a deleted or trashed version or one whose status does not allow
 * the move (for example `ready`).
 */
async function startProcessing(repo: Repo, versionId: string, now = new Date()): Promise<Start> {
  return repo.transaction(async (tx) => {
    const [version] = await tx
      .select()
      .from(versions)
      .where(eq(versions.id, versionId))
      .limit(1)
      .for("update");
    if (!version || version.deletedAt) return { kind: "skip" };
    const from = version.processingStatus;
    if (from === "processing" && version.transcodeClaimedUntil && version.transcodeClaimedUntil > now) {
      return { kind: "busy", until: version.transcodeClaimedUntil };
    }
    const attempts = version.transcodeAttempts + 1;
    const claim = { transcodeClaimedUntil: new Date(now.getTime() + TRANSCODE_LEASE_MS), transcodeAttempts: attempts };
    if (from === "processing") {
      if (attempts > MAX_TRANSCODE_ATTEMPTS) return { kind: "exhausted", attempts: version.transcodeAttempts };
      // The claim is bookkeeping, not a change anyone sees: no row_version bump.
      await tx.update(versions).set(claim).where(eq(versions.id, versionId));
      return { kind: "start", attempt: attempts };
    }
    const command: VersionProcessingCommand = from === "failed" ? "retry" : "start_processing";
    if (!versionProcessingMachine.allowedCommands(from, SYSTEM_ACTOR).includes(command)) return { kind: "skip" };
    const { to } = versionProcessingMachine.transition({ from, command, actor: SYSTEM_ACTOR });
    await tx.updateVersioned(versions, {
      id: versionId,
      expectedRowVersion: version.rowVersion,
      set: { ...claim, processingStatus: to, updatedAt: new Date() },
    });
    return { kind: "start", attempt: attempts };
  });
}

/** Renews the lease of this start; false once the version is no longer its to encode. */
async function renewClaim(repo: Repo, versionId: string, attempt: number): Promise<boolean> {
  const held = await repo
    .update(versions)
    .set({ transcodeClaimedUntil: new Date(Date.now() + TRANSCODE_LEASE_MS) })
    .where(and(eq(versions.id, versionId), eq(versions.processingStatus, "processing"), eq(versions.transcodeAttempts, attempt)))
    .returning({ id: versions.id });
  return held.length > 0;
}

/** Renews the lease while the encode runs; stopped before the version is marked. */
function holdClaim(repo: Repo, versionId: string, attempt: number) {
  const timer = setInterval(() => {
    void renewClaim(repo, versionId, attempt).catch((err: unknown) => {
      console.error(`[worker] Could not renew the transcode claim on ${versionId}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, TRANSCODE_HEARTBEAT_MS);
  return () => clearInterval(timer);
}

/** BullMQ tries a failed job again; a file that is refused would be fetched for the same answer. */
const forQueue = (err: unknown) => (err instanceof MediaRejectedError ? new UnrecoverableError(err.message) : err);

export function createVideoTranscodeProcessor(deps: {
  db: Database;
  storage: StorageClient;
  tmpRootDir: string;
  slot?: MediaSlot;
  /** Aborted when the worker is told to stop: the job goes back to the queue for the next one. */
  stopping?: AbortSignal;
}) {
  const { stopping } = deps;
  type VideoJob = Pick<Job<VideoTranscodeJobPayload>, "id" | "data"> & Partial<Pick<Job<VideoTranscodeJobPayload>, "moveToDelayed">>;

  // A delayed job keeps its attempts (BullMQ DelayedError).
  async function comeBack(job: VideoJob, token: string | undefined, at: number): Promise<never> {
    await job.moveToDelayed?.(at, token);
    throw new DelayedError();
  }

  async function processVideoJob(job: VideoJob, token?: string) {
    if (stopping?.aborted) return comeBack(job, token, Date.now() + 1_000);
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
      throw forQueue(err);
    }

    // A late job for a deleted, trashed or already finished version does nothing.
    const start = await startProcessing(repo, versionId);
    if (start.kind === "skip") return { workspaceId, versionId, skipped: true as const };
    if (start.kind === "exhausted") {
      const error = `gave up after ${start.attempts} encode attempts`;
      await moveProcessing(repo, versionId, "mark_failed", { transcodeError: error, transcodeClaimedUntil: null });
      console.error(`[alert] [worker] Transcode of ${versionId} ${error}`);
      return { workspaceId, versionId, skipped: true as const };
    }
    if (start.kind === "busy") {
      // Another encode holds the version: come back when its lease would have run out.
      if (job.moveToDelayed) return comeBack(job, token, start.until.getTime() + 1_000);
      return { workspaceId, versionId, skipped: true as const, busy: true as const };
    }

    await mkdir(workDir, { recursive: true });
    const { attempt } = start;
    const release = holdClaim(repo, versionId, attempt);
    /** Only while the version is still this start's, or gone: the next start writes to the same prefix. */
    const discard = async () => {
      const isOurs = await renewClaim(repo, versionId, attempt);
      const rows = isOurs ? [] : await repo.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).limit(1);
      if (rows.length === 0) await discardOutput(deps.storage, previewPrefix);
    };

    try {
      await untilStopped(stopping, () => deps.storage.getObjectToFile(originalObjectKey, inputPath));
      const metadata = await probeVideoMetadata(inputPath, stopping);
      const outputs = await transcodeToHlsAndAssets(inputPath, outDir, metadata, stopping);

      await untilStopped(stopping, () => storeOutput(deps.storage, previewPrefix, outputs.files, stopping));

      // D7: current version, supersede and task recompute commit with `ready`.
      release();
      const outcome = await markVersionReady(repo, {
        versionId,
        set: {
          transcodeError: null,
          transcodeClaimedUntil: null,
          transcodeAttempts: 0,
          hlsMasterKey: `${previewPrefix}/master.m3u8`,
          posterKey: `${previewPrefix}/${POSTER_FILE}`,
          // No player shows them. Versions made by `p1` keep theirs.
          vttSpriteKey: null,
          fpsNum: metadata.fpsNum,
          fpsDen: metadata.fpsDen,
          durationFrames: Math.round(
            (metadata.durationMs * metadata.fpsNum) / (metadata.fpsDen * 1000),
          ),
          width: metadata.width,
          height: metadata.height,
        },
      });

      if (outcome === "skipped") {
        // Deleted while it was encoded, or another start was faster.
        await discard();
        return { workspaceId, versionId, skipped: true as const };
      }

      return {
        workspaceId,
        versionId,
        fileCount: outputs.files.length,
        durationMs: metadata.durationMs,
      };
    } catch (err) {
      release();
      // First, while the claim still keeps the next start away.
      await discard().catch((cause: unknown) => console.error(`[worker] Could not tidy up after ${versionId}:`, cause));
      if (stopping?.aborted) {
        // As if it had not begun: free at once, and no step towards being given up.
        await repo
          .update(versions)
          .set({ transcodeClaimedUntil: null, transcodeAttempts: attempt - 1 })
          .where(and(eq(versions.id, versionId), eq(versions.processingStatus, "processing"), eq(versions.transcodeAttempts, attempt)));
        return await comeBack(job, token, Date.now() + 1_000);
      }
      await moveProcessing(
        repo,
        versionId,
        "mark_failed",
        { transcodeError: err instanceof Error ? err.message : String(err), transcodeClaimedUntil: null },
        attempt,
      );
      throw forQueue(err);
    } finally {
      release();
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  const { slot } = deps;
  // Before the claim: a job that waits for a preview does not hold its version meanwhile.
  return slot ? (...job: Parameters<typeof processVideoJob>) => slot.run(() => processVideoJob(...job)) : processVideoJob;
}

export function createVideoTranscodeWorker(options: CreateVideoWorkerOptions) {
  const processor = createVideoTranscodeProcessor({
    db: options.db,
    storage: options.storage,
    tmpRootDir: options.tmpRootDir,
    slot: options.slot,
    stopping: options.stopping,
  });

  return new Worker<VideoTranscodeJobPayload>(
    VIDEO_TRANSCODE_QUEUE_NAME,
    async (job, token) => processor(job, token),
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 1,
    },
  );
}
