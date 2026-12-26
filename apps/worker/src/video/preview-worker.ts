/**
 * Previews of raw footage (FOLDERS-V2-AND-HIERARCHY-PLAN §7.4), from the outbox
 * event `project_file.preview_requested`. One at a time, and after the videos
 * that wait for review: it steps aside for as long as one of those is encoded or
 * queued, and one that arrives meanwhile waits for the preview in the slot.
 */
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, createRepository, eq, projectFileMedia, projectFiles, type Database } from "@repo/db";
import { PREVIEW_QUEUE } from "@repo/events";
import { buildDerivedPrefix, isWorkspaceObjectKey, type StorageClient } from "@repo/storage";
import { DelayedError, Worker, type ConnectionOptions, type Job, type Queue } from "bullmq";
import { MediaRejectedError } from "./media-policy.js";
import { createMediaSlot, type MediaSlot } from "./media-slot.js";
import { renderPreview, type RenderPreview } from "./preview.js";

/** How long a job holds its file; renewed every `PREVIEW_HEARTBEAT_MS` while it runs. */
export const PREVIEW_LEASE_MS = 2 * 60_000;
export const PREVIEW_HEARTBEAT_MS = 30_000;
/** Starts before a file is given up (one that keeps crashing the worker). */
export const MAX_PREVIEW_ATTEMPTS = 5;
/** How soon a job that stepped aside looks again. */
export const PREVIEW_YIELD_MS = 30_000;

export interface PreviewJobPayload {
  workspaceId: string;
  projectFileId: string;
}

type Repo = ReturnType<ReturnType<typeof createRepository>["systemScope"]>;
type Media = typeof projectFileMedia.$inferInsert;

const mediaOf = (fileId: string) => eq(projectFileMedia.projectFileId, fileId);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The outcome of a claim that is still ours to finish; a file that is gone took its row along. */
const settle = (repo: Repo, fileId: string, set: Partial<Media>) =>
  repo
    .update(projectFileMedia)
    .set({ claimedUntil: null, ...set })
    .where(and(mediaOf(fileId), eq(projectFileMedia.status, "processing")));

type Claim =
  | { readonly kind: "start"; readonly objectKey: string }
  | { readonly kind: "skip" }
  | { readonly kind: "busy"; readonly until: Date }
  | { readonly kind: "exhausted"; readonly attempts: number };

/**
 * Claims the file's preview under a row lock, as `startProcessing` claims an
 * encode: a lease the running job renews. One that has ended belongs to a job
 * that crashed and is taken over; each start counts. The key comes from the
 * file's own row and never from the queue.
 */
async function claim(repo: Repo, fileId: string, now = new Date()): Promise<Claim> {
  return repo.transaction(async (tx) => {
    const [media] = await tx.select().from(projectFileMedia).where(mediaOf(fileId)).limit(1).for("update");
    if (!media || media.status === "ready" || media.status === "unsupported") return { kind: "skip" };
    if (media.status === "processing") {
      if (media.claimedUntil && media.claimedUntil > now) return { kind: "busy", until: media.claimedUntil };
      if (media.attempts >= MAX_PREVIEW_ATTEMPTS) return { kind: "exhausted", attempts: media.attempts };
    }
    const [file] = await tx.select({ objectKey: projectFiles.objectKey }).from(projectFiles).where(eq(projectFiles.id, fileId)).limit(1);
    if (!file) return { kind: "skip" };
    await tx
      .update(projectFileMedia)
      .set({ status: "processing", attempts: media.attempts + 1, claimedUntil: new Date(now.getTime() + PREVIEW_LEASE_MS) })
      .where(mediaOf(fileId));
    return { kind: "start", objectKey: file.objectKey };
  });
}

/** Renews the lease while the job runs. */
function holdClaim(repo: Repo, fileId: string) {
  const timer = setInterval(() => {
    void settle(repo, fileId, { claimedUntil: new Date(Date.now() + PREVIEW_LEASE_MS) }).catch((err: unknown) => {
      console.error(`[worker] Could not renew the preview claim on ${fileId}: ${messageOf(err)}`);
    });
  }, PREVIEW_HEARTBEAT_MS);
  return () => clearInterval(timer);
}

export function createPreviewProcessor(deps: {
  db: Database;
  storage: Pick<StorageClient, "getObjectToFile" | "putObjectFromFile">;
  tmpRootDir: string;
  /** A video waits for its encode or is in it. */
  isBusy: () => Promise<boolean>;
  /** Shared with the review videos, which run FFmpeg in the same container. */
  slot?: MediaSlot;
  render?: RenderPreview;
}) {
  const render = deps.render ?? renderPreview;
  const slot = deps.slot ?? createMediaSlot();
  type PreviewJob = Pick<Job<PreviewJobPayload>, "id" | "data" | "moveToDelayed">;

  // A delayed job keeps its attempts (BullMQ DelayedError).
  async function comeBack(job: PreviewJob, token: string | undefined, at: number): Promise<never> {
    await job.moveToDelayed(at, token);
    throw new DelayedError();
  }

  async function processPreviewJob(job: PreviewJob, token?: string) {
    const { workspaceId, projectFileId } = job.data;
    const repo = createRepository(deps.db).systemScope(workspaceId, "raw footage preview");
    const claimed = await claim(repo, projectFileId);
    if (claimed.kind === "skip") return { projectFileId, skipped: true as const };
    if (claimed.kind === "exhausted") {
      const error = `gave up after ${claimed.attempts} attempts`;
      await settle(repo, projectFileId, { status: "failed", error });
      console.error(`[alert] [worker] Preview of ${projectFileId} ${error}`);
      return { projectFileId, skipped: true as const };
    }
    if (claimed.kind === "busy") return comeBack(job, token, claimed.until.getTime() + 1_000);

    // Read from our own table, and still proven: a poisoned row must not reach another workspace.
    if (!isWorkspaceObjectKey(claimed.objectKey, workspaceId)) {
      await settle(repo, projectFileId, { status: "failed", error: "The original is not in this workspace." });
      return { projectFileId, skipped: true as const };
    }

    const workDir = path.join(deps.tmpRootDir, `${projectFileId}-${job.id ?? "run"}`);
    const inputPath = path.join(workDir, "input");
    const outDir = path.join(workDir, "out");
    const release = holdClaim(repo, projectFileId);
    try {
      await mkdir(outDir, { recursive: true });
      await deps.storage.getObjectToFile(claimed.objectKey, inputPath);
      const { poster, proxy, ...media } = await render(inputPath, outDir);

      const prefix = buildDerivedPrefix(workspaceId, projectFileId);
      let sizeBytes = 0;
      const store = async (name: string, contentType: string) => {
        const local = path.join(outDir, name);
        const key = `${prefix}/${name}`;
        await deps.storage.putObjectFromFile(key, local, contentType);
        sizeBytes += (await stat(local)).size;
        return key;
      };
      const posterKey = await store(poster, "image/jpeg");
      const proxyKey = proxy === null ? null : await store(proxy, "video/mp4");
      release();
      await settle(repo, projectFileId, { ...media, status: "ready", posterKey, proxyKey, sizeBytes, attempts: 0, error: null });
      return { projectFileId };
    } catch (err) {
      release();
      if (err instanceof MediaRejectedError) {
        await settle(repo, projectFileId, { status: "unsupported", error: err.message });
        return { projectFileId, unsupported: true as const };
      }
      await settle(repo, projectFileId, { status: "failed", error: messageOf(err) });
      throw err;
    } finally {
      release();
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return async (job: PreviewJob, token?: string) => {
    // The queue is asked first: between the look at the slot and the taking of it nothing can come.
    if ((await deps.isBusy()) || slot.isTaken()) return comeBack(job, token, Date.now() + PREVIEW_YIELD_MS);
    return slot.run(() => processPreviewJob(job, token));
  };
}

export function createPreviewWorker(options: {
  connection: ConnectionOptions;
  db: Database;
  storage: StorageClient;
  tmpRootDir: string;
  transcodeQueue: Pick<Queue, "getJobCounts">;
  slot: MediaSlot;
}) {
  const { connection, transcodeQueue, ...deps } = options;
  const processor = createPreviewProcessor({
    ...deps,
    isBusy: async () => Object.values(await transcodeQueue.getJobCounts("active", "waiting", "prioritized")).some((n) => n > 0),
  });
  return new Worker<PreviewJobPayload>(PREVIEW_QUEUE, processor, { connection, concurrency: 1 });
}
