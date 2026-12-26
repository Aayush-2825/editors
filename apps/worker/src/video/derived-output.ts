/** Storing what FFmpeg made under a derived prefix, and taking it away again when it came to nothing. */
import { DERIVED_CACHE_CONTROL, type StorageClient } from "@repo/storage";

/** Uploads at once: a two hour video is 10,000 small files, and one after another is mostly waiting. */
export const UPLOAD_CONCURRENCY = 10;
const UPLOAD_TRIES = 3;
const RETRY_MS = 200;

export interface OutputFile {
  readonly localPath: string;
  readonly relativeKey: string;
  readonly contentType: string;
}

/** Runs `work` on every item, `limit` at a time. After a failure nothing new starts, and what runs is waited for. */
export async function eachOf<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  const failures: unknown[] = [];
  const lane = async () => {
    for (const item of queue) {
      if (failures.length > 0) return;
      try {
        await work(item);
      } catch (err) {
        failures.push(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  if (failures.length > 0) throw failures[0];
}

const isPlaylist = (file: OutputFile) => file.relativeKey.endsWith(".m3u8");
const isMaster = (file: OutputFile) => file.relativeKey === "master.m3u8";

/**
 * Stores `files` under `prefix`. Playlists go last, the master after the others, so none ever names
 * a file that is not there. Nothing is still being written when this rejects, and once `stopping` is
 * aborted nothing more is begun.
 */
export async function storeOutput(
  storage: Pick<StorageClient, "putObjectFromFile">,
  prefix: string,
  files: readonly OutputFile[],
  stopping?: AbortSignal,
): Promise<void> {
  const put = async ({ localPath, relativeKey, contentType }: OutputFile) => {
    for (let tries = 1; ; tries++) {
      stopping?.throwIfAborted();
      try {
        return await storage.putObjectFromFile(`${prefix}/${relativeKey}`, localPath, contentType, DERIVED_CACHE_CONTROL);
      } catch (err) {
        // The S3 client does not repeat a request whose body is a stream, so one lost packet would cost the encode.
        if (tries === UPLOAD_TRIES) throw err;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 2 ** (tries - 1)));
      }
    }
  };
  await eachOf(files.filter((file) => !isPlaylist(file)), UPLOAD_CONCURRENCY, put);
  await eachOf(files.filter((file) => isPlaylist(file) && !isMaster(file)), UPLOAD_CONCURRENCY, put);
  await eachOf(files.filter(isMaster), 1, put);
}

/**
 * Deletes everything under `prefix`. The caller has made sure that nobody else writes there. It is
 * tidying after a failure, so its own failure is only logged: `purge-orphans` finds what is left.
 */
export async function discardOutput(storage: Pick<StorageClient, "listObjects" | "deleteObjects">, prefix: string): Promise<void> {
  try {
    const keys: string[] = [];
    for await (const { key } of storage.listObjects(`${prefix}/`)) keys.push(key);
    if (keys.length > 0) await storage.deleteObjects(keys);
  } catch (err) {
    console.error(`[worker] Could not remove the unfinished output under ${prefix}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
