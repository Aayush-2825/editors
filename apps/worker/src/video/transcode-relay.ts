/**
 * Drains `version.transcode_requested` rows into the transcode queue (A7a
 * interim, replaced by the A8 outbox relay). The row is written in the same
 * transaction as the version, so a crash after that commit loses nothing; the
 * relay adds the job (`jobId = versionId`, so a repeat is a no-op) and marks the
 * row processed in one transaction. Redis down means the row stays pending.
 */
import { TRANSCODE_REQUESTED_EVENT, type TranscodeRequestPayload } from "@repo/commands";
import { createRepository, eq, outboxEvents, and, isNull, type Database } from "@repo/db";
import { listPendingOutboxEvents } from "@repo/db/lookups";
import type { Queue } from "bullmq";
import type { VideoTranscodeJobPayload } from "./video-worker.js";

export const TRANSCODE_RELAY_INTERVAL_MS = 2_000;
const BATCH = 50;

export type TranscodeQueue = Pick<Queue<VideoTranscodeJobPayload>, "add">;

const REQUIRED_FIELDS = ["workspaceId", "assetId", "versionId", "originalObjectKey", "previewPrefix"] as const;

/**
 * An outbox payload is data. It must name the workspace the row belongs to and carry every field as a
 * non-empty string before it reaches the queue; the worker then checks the keys against it again.
 */
function checkedPayload(raw: unknown, eventWorkspaceId: string): TranscodeRequestPayload {
  const payload = (raw ?? {}) as Record<string, unknown>;
  for (const field of REQUIRED_FIELDS) {
    if (typeof payload[field] !== "string" || payload[field] === "") {
      throw new Error(`payload.${field} is missing or not a string`);
    }
  }
  if (payload.workspaceId !== eventWorkspaceId) {
    throw new Error("payload workspace does not match the event's workspace");
  }
  return payload as unknown as TranscodeRequestPayload;
}

/** One pass; returns how many events were handed to the queue. */
export async function relayTranscodeRequests(
  db: Database,
  queue: TranscodeQueue,
  log: (message: string) => void = console.error,
): Promise<number> {
  const pending = await listPendingOutboxEvents(db, TRANSCODE_REQUESTED_EVENT, BATCH);
  let relayed = 0;
  for (const { id, workspaceId } of pending) {
    const repo = createRepository(db).systemScope(workspaceId, "transcode relay");
    // Each row on its own: one that cannot be queued stays pending (its transaction rolls
    // back) and the rows behind it still go. Counters and a dead-letter state come with A8.
    const done = await repo.transaction(async (tx) => {
      // SKIP LOCKED: two relays (or a restart overlap) never take the same row.
      const [event] = await tx
        .select()
        .from(outboxEvents)
        .where(and(eq(outboxEvents.id, id), isNull(outboxEvents.processedAt)))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!event) return false;
      const payload = checkedPayload(event.payload, event.workspaceId);
      // A failure here rolls the transaction back and leaves the row pending.
      await queue.add("transcode", payload satisfies VideoTranscodeJobPayload, { jobId: payload.versionId });
      await tx.update(outboxEvents).set({ processedAt: new Date() }).where(eq(outboxEvents.id, id));
      return true;
    }).catch((err: unknown) => {
      log(`[worker] Transcode request ${id} could not be queued: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    });
    if (done) relayed++;
  }
  return relayed;
}

export function startTranscodeRelay(db: Database, queue: TranscodeQueue, log: (message: string) => void = console.error) {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const tick = async () => {
    try {
      await relayTranscodeRequests(db, queue, log);
    } catch (err) {
      log(`[worker] Transcode relay pass failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const timer = setInterval(() => {
    if (stopped) return;
    running = running.then(tick);
  }, TRANSCODE_RELAY_INTERVAL_MS);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
