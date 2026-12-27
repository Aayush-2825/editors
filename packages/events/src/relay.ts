/**
 * The generic outbox relay (ARCHITECTURE §6.4), replacing the A7a transcode
 * relay. A pass claims a batch (SKIP LOCKED, a 30 s claim that counts as an
 * attempt), checks each event and hands it to every queue its type routes to:
 *
 * - claimed more than `OUTBOX_MAX_ATTEMPTS` times: a relay keeps crashing on
 *   it before it can record a failure, so it goes `dead` with an `[alert]`
 *   before anything is published;
 * - an unknown type, schema version or aggregate, a payload the catalogue
 *   rejects, or a payload naming another workspace: poison, `dead` + `[alert]`;
 * - a queue refusing the job: back to `pending` with backoff, `dead` + `[alert]`
 *   once the attempts are spent;
 * - otherwise `published`. Queues dedupe on the job id, so publishing again
 *   after a crash between `add` and the mark adds nothing.
 *
 * The store and the queues are given, so this runs against Postgres and BullMQ
 * in the worker and against fakes in unit tests.
 */
import { OUTBOX_MAX_ATTEMPTS } from "@repo/shared";
import { parseEventPayload } from "./catalogue.js";
import { destinationsFor, type RouteEvent } from "./routes.js";

export interface RelayEvent {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: string;
  readonly schemaVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly aggregateSeq: number;
  readonly actor: { kind: string; id: string } | null;
  readonly payload: Record<string, unknown>;
  /** Claims so far, this one included. */
  readonly attempts: number;
  readonly occurredAt: Date;
}

export interface OutboxStore {
  claim(options: { readonly limit: number; readonly claimSeconds: number }): Promise<RelayEvent[]>;
  published(ids: readonly string[]): Promise<void>;
  /** Back to pending with backoff, or dead once attempts are spent; returns which. */
  failed(event: Pick<RelayEvent, "id" | "attempts">, error: string): Promise<"pending" | "dead">;
  dead(id: string, error: string): Promise<void>;
}

/** The part of a BullMQ `Queue` the relay uses. */
export interface RelayQueue {
  add(name: string, data: Record<string, unknown>, options: { jobId: string; delay?: number }): Promise<unknown>;
}

export interface RelayOptions {
  readonly store: OutboxStore;
  /** The queue for a destination name; a missing queue is a failed publish. */
  readonly queue: (name: string) => RelayQueue | undefined;
  readonly log?: (message: string) => void;
  readonly batch?: number;
  readonly claimSeconds?: number;
}

export interface RelayPassResult {
  readonly claimed: number;
  readonly published: number;
  readonly retried: number;
  readonly dead: number;
}

export const RELAY_BATCH = 50;
export const RELAY_CLAIM_SECONDS = 30;
export const RELAY_INTERVAL_MS = 1_000;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The job data for a destination without its own shape: the event, as consumers read it. */
export const eventEnvelope = (event: RelayEvent, payload: Record<string, unknown>) => ({
  eventId: event.id,
  type: event.type,
  schemaVersion: event.schemaVersion,
  workspaceId: event.workspaceId,
  aggregateType: event.aggregateType,
  aggregateId: event.aggregateId,
  aggregateSeq: event.aggregateSeq,
  actor: event.actor,
  occurredAt: event.occurredAt.toISOString(),
  payload,
});

/** Why the event can never be published, or null when it can. */
function poison(event: RelayEvent): { error: string } | { payload: Record<string, unknown> } {
  const parsed = parseEventPayload(event);
  if (!parsed.ok) return { error: parsed.error };
  const named = parsed.payload.workspaceId;
  if (named !== undefined && named !== event.workspaceId) {
    return { error: `${event.type} payload names another workspace than its event` };
  }
  return { payload: parsed.payload };
}

/** One pass over the due events. */
export async function relayOutboxOnce(options: RelayOptions): Promise<RelayPassResult> {
  const log = options.log ?? console.error;
  const batch = await options.store.claim({
    limit: options.batch ?? RELAY_BATCH,
    claimSeconds: options.claimSeconds ?? RELAY_CLAIM_SECONDS,
  });
  const published: string[] = [];
  let retried = 0;
  let dead = 0;

  for (const event of batch) {
    const label = `outbox event ${event.id} (${event.type})`;
    if (event.attempts > OUTBOX_MAX_ATTEMPTS) {
      const error = `claimed ${event.attempts} times without finishing; a relay keeps crashing on it`;
      await options.store.dead(event.id, error);
      log(`[alert] [worker] ${label} is dead: ${error}`);
      dead++;
      continue;
    }
    const checked = poison(event);
    if ("error" in checked) {
      await options.store.dead(event.id, checked.error);
      log(`[alert] [worker] ${label} is dead (poison): ${checked.error}`);
      dead++;
      continue;
    }

    const route: RouteEvent = { id: event.id, payload: checked.payload };
    try {
      for (const destination of destinationsFor(event.type as Parameters<typeof destinationsFor>[0])) {
        const queue = options.queue(destination.queue);
        if (!queue) throw new Error(`no queue ${destination.queue}`);
        const data = destination.data ? destination.data(route) : eventEnvelope(event, checked.payload);
        const delay = destination.delayMs === undefined ? {} : { delay: destination.delayMs };
        await queue.add(destination.jobName, data, { jobId: destination.jobId(route), ...delay });
      }
      published.push(event.id);
    } catch (error) {
      const outcome = await options.store.failed(event, message(error));
      if (outcome === "dead") {
        dead++;
        log(`[alert] [worker] ${label} is dead after ${event.attempts} attempts: ${message(error)}`);
      } else {
        retried++;
        log(`[worker] ${label} could not be published (attempt ${event.attempts}): ${message(error)}`);
      }
    }
  }

  await options.store.published(published);
  return { claimed: batch.length, published: published.length, retried, dead };
}

/** Runs a pass every `intervalMs`, one at a time; `stop` waits for the pass in flight. */
export function startOutboxRelay(options: RelayOptions & { readonly intervalMs?: number }) {
  const log = options.log ?? console.error;
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const tick = async () => {
    try {
      await relayOutboxOnce(options);
    } catch (error) {
      log(`[worker] Outbox relay pass failed: ${message(error)}`);
    }
  };
  const timer = setInterval(() => {
    if (stopped) return;
    running = running.then(tick);
  }, options.intervalMs ?? RELAY_INTERVAL_MS);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
