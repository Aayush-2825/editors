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
  uploadReservations,
  uploadSessions,
  writeAuditLog,
  type Database,
} from "@repo/db";
import { listAbandonedUploadSessions, listUncleanedUploadSessions } from "@repo/db/lookups";
import { cleanupSessionStorage, type StorageClient } from "@repo/storage";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const UPLOAD_JANITOR_QUEUE_NAME = "upload-janitor";
const BATCH = 200;

export interface JanitorResult {
  expired: number;
  cleaned: number;
  failed: number;
}

export async function runUploadJanitor(
  db: Database,
  storage: StorageClient,
  now: Date = new Date(),
): Promise<JanitorResult> {
  const result: JanitorResult = { expired: 0, cleaned: 0, failed: 0 };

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
        metadata: { projectId: session.projectId },
      });
      return true;
    });
    if (expired) result.expired++;
  }

  for (const { id, workspaceId } of await listUncleanedUploadSessions(db, BATCH)) {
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
      // Left unmarked: the next run tries again.
      result.failed++;
      console.error(`[worker] Upload cleanup for ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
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

