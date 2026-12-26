/**
 * The worker's side of the outbox relay (§6.4): the Postgres store from
 * `@repo/db/outbox`, one BullMQ queue per destination, and the §6.5 metrics.
 * The relay itself is `@repo/events`.
 */
import { claimOutboxBatch, markOutboxDead, markOutboxFailed, markOutboxPublished, outboxStats, type OutboxStats } from "@repo/db/outbox";
import type { Database } from "@repo/db";
import { RELAY_INTERVAL_MS, relayOutboxOnce, TRANSCODE_QUEUE, type OutboxStore, type RelayQueue } from "@repo/events";
import { finishWithin } from "./lifecycle.js";

export function databaseOutboxStore(db: Database): OutboxStore {
  return {
    claim: (options) => claimOutboxBatch(db, options),
    published: (ids) => markOutboxPublished(db, ids),
    failed: (event, error) => markOutboxFailed(db, event, error),
    dead: (id, error) => markOutboxDead(db, id, error),
  };
}

/** How long a stop waits for a pass: what one leaves claimed is published again once the claim ends. */
const RELAY_STOP_MS = 5_000;

/**
 * Runs a pass every second, one at a time: the seconds a slow pass takes are skipped, not made up for
 * one after another. `stop` starts no more and waits a while for the one that runs.
 */
export function startWorkerOutboxRelay(options: {
  readonly db: Database;
  readonly queues: Readonly<Record<string, RelayQueue>>;
  readonly log?: (message: string) => void;
}) {
  const { log = console.error } = options;
  const relay = { store: databaseOutboxStore(options.db), queue: (name: string) => options.queues[name], log };
  let running: Promise<void> | null = null;
  const pass = async () => {
    try {
      await relayOutboxOnce(relay);
    } catch (error) {
      log(`[worker] Outbox relay pass failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = null;
    }
  };
  const timer = setInterval(() => (running ??= pass()), RELAY_INTERVAL_MS);
  return {
    async stop() {
      clearInterval(timer);
      if (running) await finishWithin(RELAY_STOP_MS, [running]);
    },
  };
}

/** §6.5: alert when the oldest undelivered event is over a minute old, or any event is dead. */
export const OUTBOX_LAG_ALERT_SECONDS = 60;
export const OUTBOX_STATS_INTERVAL_MS = 15_000;

export function watchOutbox(db: Database, log: (message: string) => void = console.error) {
  let latest: OutboxStats | null = null;
  let isChecking = false;
  const check = async () => {
    if (isChecking) return;
    isChecking = true;
    try {
      latest = await outboxStats(db);
      if (latest.lagSeconds > OUTBOX_LAG_ALERT_SECONDS) {
        log(`[alert] [worker] Outbox lag is ${latest.lagSeconds}s (${latest.pending} undelivered)`);
      }
      if (latest.dead > 0) log(`[alert] [worker] ${latest.dead} outbox events are dead`);
    } catch (err) {
      log(`[worker] Could not read outbox stats: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      isChecking = false;
    }
  };
  void check();
  const timer = setInterval(() => void check(), OUTBOX_STATS_INTERVAL_MS);
  return {
    stats: () => latest,
    stop: () => clearInterval(timer),
  };
}

export { TRANSCODE_QUEUE };
