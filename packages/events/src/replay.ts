/**
 * `pnpm events:replay` (ARCHITECTURE §6.5): redelivers published events to one
 * consumer. Replaying never duplicates work: a consumer skips an event it has
 * already processed, so this only fills what is missing.
 *
 * For each candidate (published, in the window, not processed by the consumer):
 * - its job failed in BullMQ: `retry()` it;
 * - its job is waiting, active or delayed: leave it;
 * - its job completed without a processed record, or no job exists: remove the
 *   old one and add it again under the same job id.
 * Dead events (`--include-dead`) go back to `pending` so the relay delivers them
 * to every consumer; consumers that already processed them skip them.
 *
 * Rows carried over from the A7a outbox keep their old payload keys (`legacyId`,
 * `legacyIdempotencyKey`) and were processed under the old regime: they are
 * skipped and counted, never parsed. Anything else the catalogue rejects is
 * skipped and counted as poison.
 */
import { parseEventPayload, type EventType } from "./catalogue.js";
import { eventEnvelope, type RelayEvent } from "./relay.js";
import { destinationsFor, typesForQueue } from "./routes.js";

export interface ReplayCandidateEvent extends RelayEvent {
  readonly status: "published" | "dead";
}

export interface ReplayQuery {
  readonly types: readonly string[];
  readonly from: Date;
  readonly to?: Date;
  readonly workspaceId?: string;
  readonly includeDead: boolean;
  readonly processedBy?: string;
}

export interface ReplayStore {
  candidates(query: ReplayQuery): Promise<ReplayCandidateEvent[]>;
  revive(ids: readonly string[]): Promise<number>;
}

export interface ReplayJob {
  getState(): Promise<string>;
  retry(): Promise<unknown>;
  remove(): Promise<unknown>;
}

export interface ReplayQueue {
  getJob(id: string): Promise<ReplayJob | undefined>;
  add(name: string, data: Record<string, unknown>, options: { jobId: string }): Promise<unknown>;
}

export interface ReplayOptions {
  readonly store: ReplayStore;
  readonly queue: ReplayQueue;
  /** The consumer queue's name, from `ROUTES`. */
  readonly queueName: string;
  /** Consumers that keep `processed_events` rows; the others redeliver every candidate. */
  readonly processedBy?: string;
  readonly from: Date;
  readonly to?: Date;
  readonly workspaceId?: string;
  readonly includeDead?: boolean;
  readonly dryRun?: boolean;
  readonly log?: (message: string) => void;
}

export interface ReplaySummary {
  readonly considered: number;
  readonly retried: number;
  readonly readded: number;
  readonly inFlight: number;
  readonly revived: number;
  readonly skippedLegacy: number;
  readonly skippedPoison: number;
  readonly dryRun: boolean;
}

const IN_FLIGHT = new Set(["waiting", "active", "delayed", "waiting-children", "prioritized"]);

/** Keys the A7a migration added to payloads it carried over. */
export const isLegacyPayload = (payload: Record<string, unknown>) => "legacyId" in payload || "legacyIdempotencyKey" in payload;

export async function replayEvents(options: ReplayOptions): Promise<ReplaySummary> {
  const log = options.log ?? console.log;
  const dryRun = options.dryRun ?? false;
  const candidates = await options.store.candidates({
    types: typesForQueue(options.queueName),
    from: options.from,
    to: options.to,
    workspaceId: options.workspaceId,
    includeDead: options.includeDead ?? false,
    processedBy: options.processedBy,
  });

  const counts = { retried: 0, readded: 0, inFlight: 0, revived: 0, skippedLegacy: 0, skippedPoison: 0 };
  const dead: string[] = [];

  for (const event of candidates) {
    if (isLegacyPayload(event.payload)) {
      counts.skippedLegacy++;
      continue;
    }
    const parsed = parseEventPayload(event);
    if (!parsed.ok) {
      counts.skippedPoison++;
      log(`[replay] skipping outbox event ${event.id} (${event.type}): ${parsed.error}`);
      continue;
    }
    if (event.status === "dead") {
      dead.push(event.id);
      continue;
    }

    const destination = destinationsFor(event.type as EventType).find((d) => d.queue === options.queueName);
    if (!destination) continue;
    const route = { id: event.id, payload: parsed.payload };
    const jobId = destination.jobId(route);
    const job = await options.queue.getJob(jobId);
    const state = job ? await job.getState() : null;

    if (job && state === "failed") {
      if (!dryRun) await job.retry();
      counts.retried++;
    } else if (state && IN_FLIGHT.has(state)) {
      counts.inFlight++;
    } else {
      if (!dryRun) {
        if (job) await job.remove();
        const data = destination.data ? destination.data(route) : eventEnvelope(event, parsed.payload);
        await options.queue.add(destination.jobName, data, { jobId });
      }
      counts.readded++;
    }
  }

  if (dead.length > 0) {
    counts.revived = dryRun ? dead.length : await options.store.revive(dead);
  }

  return { considered: candidates.length, dryRun, ...counts };
}
