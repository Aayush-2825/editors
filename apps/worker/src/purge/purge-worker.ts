/** The daily purge of what was deleted 30 days ago; `purgeWorkspace` holds the rules. */
import { purgeWorkspace, type PurgedMedia, type PurgeResult } from "@repo/commands";
import { createRepository, type Database } from "@repo/db";
import { listWorkspaceIds } from "@repo/db/lookups";
import { buildWorkspaceDerivedRoot, isWorkspaceDerivedKey, isWorkspaceObjectKey, type StorageClient } from "@repo/storage";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const PURGE_QUEUE_NAME = "media-purge";

/** A stored key is data: nothing outside the workspace's own root is ever deleted. */
async function deleteMedia(storage: StorageClient, workspaceId: string, { originals, derived, ids }: PurgedMedia): Promise<void> {
  const keys = new Set([
    ...originals.filter((key) => isWorkspaceObjectKey(key, workspaceId)),
    ...derived.filter((key) => isWorkspaceDerivedKey(key, workspaceId)),
  ]);
  for (const id of ids) {
    for await (const { key } of storage.listObjects(`${buildWorkspaceDerivedRoot(workspaceId)}${id}/`)) keys.add(key);
  }
  await storage.deleteObjects([...keys]);
}

export async function runPurge(db: Database, storage: StorageClient, now = new Date()): Promise<PurgeResult> {
  const total: PurgeResult = { purged: 0, failed: 0 };
  for (const { workspaceId } of await listWorkspaceIds(db)) {
    try {
      const repo = createRepository(db).systemScope(workspaceId, "media purge");
      const { purged, failed } = await purgeWorkspace(repo, (media) => deleteMedia(storage, workspaceId, media), now);
      total.purged += purged;
      total.failed += failed;
    } catch (err) {
      total.failed++;
      console.error(`[purge] workspace ${workspaceId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return total;
}

export function createPurgeWorker(options: { connection: ConnectionOptions; db: Database; storage: StorageClient }) {
  return new Worker<void, PurgeResult>(PURGE_QUEUE_NAME, () => runPurge(options.db, options.storage), {
    connection: options.connection,
    concurrency: 1,
  });
}

export async function schedulePurge(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(PURGE_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "media-purge",
    { pattern: "20 3 * * *", tz: "UTC" },
    { name: "media-purge", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}
