/**
 * Old script comments become comments (SCRIPTS-V2-PLAN §2.3). Runs when the worker starts and
 * every five minutes after, because an API from before may still write the old table; with nothing
 * left to move it is one query.
 */
import { listScriptsWithOldComments, moveScriptComments, type Database } from "@repo/db";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export const SCRIPT_COMMENTS_QUEUE_NAME = "script-comments-conversion";

export interface ScriptCommentsResult {
  /** Scripts that had something to move and have all of it now. */
  scripts: number;
  converted: number;
  /** Moved before, and resolved through the old API since. */
  resolved: number;
  /** Left as they were: for an operator to look at. */
  failed: string[];
}

export async function convertScriptComments(db: Database): Promise<ScriptCommentsResult> {
  const result: ScriptCommentsResult = { scripts: 0, converted: 0, resolved: 0, failed: [] };
  for (const { workspaceId, scriptId } of await listScriptsWithOldComments(db)) {
    try {
      const moved = await moveScriptComments(db, workspaceId, scriptId);
      result.scripts++;
      result.converted += moved.converted;
      result.resolved += moved.resolved;
    } catch (err) {
      result.failed.push(scriptId);
      console.error(`[alert] [worker] The comments of script ${scriptId} were not moved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

export function createScriptCommentsWorker(options: { connection: ConnectionOptions; db: Database }) {
  return new Worker<void, ScriptCommentsResult>(SCRIPT_COMMENTS_QUEUE_NAME, () => convertScriptComments(options.db), {
    connection: options.connection,
    concurrency: 1,
  });
}

export async function scheduleScriptComments(connection: ConnectionOptions): Promise<Queue> {
  const queue = new Queue(SCRIPT_COMMENTS_QUEUE_NAME, { connection });
  // The first run of a scheduler with `every` is at once.
  await queue.upsertJobScheduler(
    "script-comments",
    { every: 5 * 60_000 },
    { name: "script-comments", opts: { removeOnComplete: 20, removeOnFail: 50 } },
  );
  return queue;
}
