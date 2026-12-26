/** What keeps the worker process up, and what lets it go down in time (§9.3). */
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A worker emits `error` when Redis fails it, and Node ends the process over one nobody listens to. */
export function reportWorkerErrors(workers: Iterable<{ readonly name: string; on(event: "error", listener: (err: Error) => void): unknown }>): void {
  for (const worker of workers) worker.on("error", (err) => console.error(`[worker] BullMQ ${worker.name} worker error: ${err.message}`));
}

/** Docker kills what still runs 10 s after its SIGTERM. */
export const SHUTDOWN_MS = 8_000;

/** Waits for all of `work`, at most `ms`; false if some of it was not done by then. A failure is logged. */
export async function finishWithin(ms: number, work: readonly Promise<unknown>[]): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, ms, false)));
  const done = Promise.all(work.map((one) => one.catch((err: unknown) => console.error(`[worker] Error while stopping: ${messageOf(err)}`)))).then(() => true);
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A working folder nothing was written to for this long belongs to nobody: an upload of what is in it takes minutes. */
export const STALE_WORK_MS = 60 * 60_000;
/** `{version or file id}-{job id}`, as the media workers name them. */
const WORK_DIR = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i;

async function newestChange(target: string): Promise<number> {
  const { mtimeMs } = await lstat(target);
  const inside = await readdir(target, { recursive: true, withFileTypes: true });
  let newest = mtimeMs;
  for (const entry of inside) newest = Math.max(newest, (await lstat(path.join(entry.parentPath, entry.name))).mtimeMs);
  return newest;
}

/**
 * Removes the originals and half-made proxies a crash left: the folder is a volume that outlives the
 * container. A folder another worker is using, or that is not a job's, stays. Returns how many went.
 */
export async function sweepTranscodeTmp(root: string, now = Date.now()): Promise<number> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !WORK_DIR.test(entry.name)) continue;
    const target = path.join(root, entry.name);
    try {
      if (now - (await newestChange(target)) < STALE_WORK_MS) continue;
      await rm(target, { recursive: true, force: true });
      removed++;
    } catch (err) {
      console.error(`[worker] Could not sweep ${target}: ${messageOf(err)}`);
    }
  }
  return removed;
}
