/**
 * Upload janitor (A7a). Every few minutes:
 *  1. sessions still open (or stuck completing) past `expires_at` become
 *     `expired`, with their reservation, and one system audit row, in one
 *     transaction, which frees the reserved quota;
 *  2. after that commit, storage is cleaned for every aborted or expired
 *     session whose `storage_cleaned_at` is empty (so a failed cleanup is
 *     retried by the next run, and a crash between 1 and 2 loses nothing).
 * Storage is touched only through `cleanupSessionStorage`, which deletes keys
 * derived from the session's own key under `workspaces/{ws}/uploads/{id}/`.
 */
import {
  and,
  createRepository,
  eq,
  inArray,
  isNotNull,
  uploadReservations,
  uploadSessions,
  writeAuditLog,
  type Database,
} from "@repo/db";
import { listAbandonedUploadSessions, listUncleanedUploadSessions, listWorkspaceIds } from "@repo/db/lookups";
import { cleanupSessionStorage, type StorageClient } from "@repo/storage";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const UPLOAD_JANITOR_QUEUE_NAME = "upload-janitor";
const BATCH = 200;
/**
 * Failed tries from which on each one raises an alert (A8). It is still tried, once a day: storage that
 * was away for a day or two would otherwise keep the file, and the bill for it, for good.
 */
export const CLEANUP_ALERT_ATTEMPTS = 10;

/** Backoff before the next cleanup try: 2^attempts minutes, at most a day. */
export const cleanupBackoffMs = (attempts: number) => Math.min(2 ** attempts, 24 * 60) * 60_000;

export interface JanitorResult {
  expired: number;
  cleaned: number;
  failed: number;
  /** Of the failed ones, those that raised an alert. */
  stuck: number;
}

export async function runUploadJanitor(
  db: Database,
  storage: StorageClient,
  now: Date = new Date(),
): Promise<JanitorResult> {
  const result: JanitorResult = { expired: 0, cleaned: 0, failed: 0, stuck: 0 };

  for (const { id, workspaceId } of await listAbandonedUploadSessions(db, now, BATCH)) {
    const repo = createRepository(db).systemScope(workspaceId, "upload expiry");
    const expired = await repo.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(uploadSessions)
        .where(eq(uploadSessions.id, id))
        .limit(1)
        .for("update");
      // Re-checked under the lock: a complete that won the race keeps its session.
      if (!session || !["open", "completing"].includes(session.status) || session.expiresAt >= now) return false;
      await tx.update(uploadSessions).set({ status: "expired", updatedAt: now }).where(eq(uploadSessions.id, id));
      await tx
        .update(uploadReservations)
        .set({ status: "expired", updatedAt: now })
        .where(and(eq(uploadReservations.id, session.reservationId), eq(uploadReservations.status, "reserved")));
      await writeAuditLog(tx, {
        workspaceId,
        actorUserId: null,
        action: "upload.expired",
        targetType: "upload_session",
        targetId: id,
        metadata: { projectId: session.projectId, actor: { kind: "system", id: "upload_expired" } },
      });
      return true;
    });
    if (expired) result.expired++;
  }

  for (const { id, workspaceId } of await listUncleanedUploadSessions(db, BATCH, now)) {
    const repo = createRepository(db).systemScope(workspaceId, "upload storage cleanup");
    const [session] = await repo.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1);
    if (!session) continue;
    try {
      await cleanupSessionStorage(storage, session);
      await repo
        .update(uploadSessions)
        .set({ storageCleanedAt: new Date() })
        .where(and(eq(uploadSessions.id, id), inArray(uploadSessions.status, ["aborted", "expired"])));
      result.cleaned++;
    } catch (err) {
      // Counted, then retried with backoff, for as long as it takes.
      const error = err instanceof Error ? err.message : String(err);
      const attempts = session.cleanupAttempts + 1;
      await repo
        .update(uploadSessions)
        .set({
          cleanupAttempts: attempts,
          cleanupNextAttemptAt: new Date(now.getTime() + cleanupBackoffMs(attempts)),
        })
        .where(eq(uploadSessions.id, id));
      result.failed++;
      if (attempts >= CLEANUP_ALERT_ATTEMPTS) {
        result.stuck++;
        console.error(`[alert] [worker] Upload cleanup for ${id} failed ${attempts} times: ${error}`);
      } else {
        console.error(`[worker] Upload cleanup for ${id} failed (attempt ${attempts}): ${error}`);
      }
    }
  }
  return result;
}

/** Takes up again what earlier versions gave up after ten tries (`cleanup_dead_at`). Returns how many. */
export async function reviveUploadCleanups(db: Database): Promise<number> {
  const repository = createRepository(db);
  let revived = 0;
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    const rows = await repository
      .systemScope(workspaceId, "upload storage cleanup")
      .update(uploadSessions)
      .set({ cleanupDeadAt: null, cleanupNextAttemptAt: null })
      .where(isNotNull(uploadSessions.cleanupDeadAt))
      .returning({ id: uploadSessions.id });
    revived += rows.length;
  }
  return revived;
}

export function createUploadJanitorWorker(options: { connection: ConnectionOptions; db: Database; storage: StorageClient }) {
  return new Worker<void, JanitorResult>(UPLOAD_JANITOR_QUEUE_NAME, () => runUploadJanitor(options.db, options.storage), {
    connection: options.connection,
    concurrency: 1,
  });
}

export async function scheduleUploadJanitor(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(UPLOAD_JANITOR_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "upload-janitor",
    { every: 5 * 60_000 },
    { name: "upload-janitor", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}

