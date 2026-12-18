/**
 * The worker's side of the outbox relay (§6.4): the Postgres store from
 * `@repo/db/outbox`, one BullMQ queue per destination, and the §6.5 metrics.
 * The relay itself is `@repo/events`.
 */
import { claimOutboxBatch, markOutboxDead, markOutboxFailed, markOutboxPublished, outboxStats, type OutboxStats } from "@repo/db/outbox";
import type { Database } from "@repo/db";
import { startOutboxRelay, TRANSCODE_QUEUE, type OutboxStore, type RelayQueue } from "@repo/events";

export function databaseOutboxStore(db: Database): OutboxStore {
  return {
    claim: (options) => claimOutboxBatch(db, options),
    published: (ids) => markOutboxPublished(db, ids),
    failed: (event, error) => markOutboxFailed(db, event, error),
    dead: (id, error) => markOutboxDead(db, id, error),
  };
}

export function startWorkerOutboxRelay(options: {
  readonly db: Database;
  readonly queues: Readonly<Record<string, RelayQueue>>;
  readonly log?: (message: string) => void;
}) {
  return startOutboxRelay({
    store: databaseOutboxStore(options.db),
    queue: (name) => options.queues[name],
    log: options.log,
  });
}

/** §6.5: alert when the oldest undelivered event is over a minute old, or any event is dead. */
export const OUTBOX_LAG_ALERT_SECONDS = 60;
export const OUTBOX_STATS_INTERVAL_MS = 15_000;

export function watchOutbox(db: Database, log: (message: string) => void = console.error) {
  let latest: OutboxStats | null = null;
  const check = async () => {
    try {
      latest = await outboxStats(db);
      if (latest.lagSeconds > OUTBOX_LAG_ALERT_SECONDS) {
        log(`[alert] [worker] Outbox lag is ${latest.lagSeconds}s (${latest.pending} undelivered)`);
      }
      if (latest.dead > 0) log(`[alert] [worker] ${latest.dead} outbox events are dead`);
    } catch (err) {
      log(`[worker] Could not read outbox stats: ${err instanceof Error ? err.message : String(err)}`);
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
