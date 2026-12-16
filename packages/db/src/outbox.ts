/**
 * The relay side of the transactional outbox (ARCHITECTURE §6.4). Import as
 * `@repo/db/outbox`. The relay works across every workspace, so these run on
 * the raw handle, like `@repo/db/lookups`; they only ever touch
 * `outbox_events` and never read or change tenant content.
 *
 * Writing an event is not here: commands append it through their scoped
 * transaction (`appendEvent` in `@repo/commands`).
 */
import { OUTBOX_MAX_ATTEMPTS } from "@repo/shared";
import { sql } from "drizzle-orm";
import { rawDatabase, type Database } from "./handle.js";

export interface ClaimedOutboxEvent {
  /** bigint, serialised as a string (§6.4). */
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

interface OutboxRow extends Record<string, unknown> {
  id: string | number | bigint;
  workspace_id: string;
  type: string;
  schema_version: number;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_seq: number;
  actor: { kind: string; id: string } | null;
  payload: Record<string, unknown>;
  attempts: number;
  occurred_at: string | Date;
}

const toEvent = (row: OutboxRow): ClaimedOutboxEvent => ({
  id: String(row.id),
  workspaceId: row.workspace_id,
  type: row.type,
  schemaVersion: Number(row.schema_version),
  aggregateType: row.aggregate_type,
  aggregateId: row.aggregate_id,
  aggregateSeq: Number(row.aggregate_seq),
  actor: row.actor,
  payload: row.payload,
  attempts: Number(row.attempts),
  occurredAt: new Date(row.occurred_at),
});

/**
 * Claims up to `limit` due events in one short transaction: pending rows whose
 * `next_attempt_at` has come, and claimed rows whose claim ran out (a relay
 * that crashed after claiming). `SKIP LOCKED` keeps two relays apart. A claim
 * counts as an attempt and moves `next_attempt_at` to the claim's end, so an
 * expired claim matches the same predicate with no separate sweep.
 */
export async function claimOutboxBatch(
  db: Database,
  options: { readonly limit: number; readonly claimSeconds: number },
): Promise<ClaimedOutboxEvent[]> {
  const result = await rawDatabase(db).execute<OutboxRow>(sql`
    UPDATE outbox_events AS o
       SET status = 'claimed',
           attempts = o.attempts + 1,
           claimed_until = now() + make_interval(secs => ${options.claimSeconds}),
           next_attempt_at = now() + make_interval(secs => ${options.claimSeconds})
     WHERE o.id IN (
       SELECT id FROM outbox_events
        WHERE status IN ('pending', 'claimed') AND next_attempt_at <= now()
        ORDER BY id
        LIMIT ${options.limit}
        FOR UPDATE SKIP LOCKED
     )
     RETURNING o.id, o.workspace_id, o.type, o.schema_version, o.aggregate_type, o.aggregate_id,
               o.aggregate_seq, o.actor, o.payload, o.attempts, o.occurred_at`);
  return result.rows.map(toEvent).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

/** Published to every subscribed queue. Only a row this relay still holds is changed. */
export async function markOutboxPublished(db: Database, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await rawDatabase(db).execute(sql`
    UPDATE outbox_events
       SET status = 'published', published_at = now(), claimed_until = NULL, last_error = NULL
     WHERE id = ANY(${sql.raw(`ARRAY[${ids.map((id) => `${BigInt(id)}`).join(",")}]::bigint[]`)})
       AND status = 'claimed'`);
}

/**
 * Publishing failed: back to `pending` with exponential backoff (2^attempts s,
 * at most 10 min, with jitter), or `dead` once the attempts are spent.
 * Returns the status the row ends in.
 */
export async function markOutboxFailed(
  db: Database,
  event: Pick<ClaimedOutboxEvent, "id" | "attempts">,
  error: string,
): Promise<"pending" | "dead"> {
  if (event.attempts >= OUTBOX_MAX_ATTEMPTS) {
    await markOutboxDead(db, event.id, error);
    return "dead";
  }
  const base = Math.min(2 ** event.attempts, 600);
  const delaySeconds = base / 2 + Math.random() * (base / 2);
  await rawDatabase(db).execute(sql`
    UPDATE outbox_events
       SET status = 'pending',
           claimed_until = NULL,
           next_attempt_at = now() + make_interval(secs => ${delaySeconds}),
           last_error = ${error.slice(0, 2000)}
     WHERE id = ${BigInt(event.id)} AND status = 'claimed'`);
  return "pending";
}

/** Never retried (a poison payload, or attempts spent); `events:replay --include-dead` revives it. */
export async function markOutboxDead(db: Database, id: string, error: string): Promise<void> {
  await rawDatabase(db).execute(sql`
    UPDATE outbox_events
       SET status = 'dead', claimed_until = NULL, last_error = ${error.slice(0, 2000)}
     WHERE id = ${BigInt(id)} AND status IN ('pending', 'claimed')`);
}

export interface OutboxStats {
  /** Seconds since the oldest due, undelivered event occurred; 0 when none. */
  readonly lagSeconds: number;
  readonly pending: number;
  readonly dead: number;
}

/** §6.5 metrics: alert when lag > 60 s or dead > 0. */
export async function outboxStats(db: Database): Promise<OutboxStats> {
  const result = await rawDatabase(db).execute<{ lag: string | number | null; pending: string | number; dead: string | number }>(sql`
    SELECT
      EXTRACT(EPOCH FROM now() - min(occurred_at) FILTER (WHERE status IN ('pending', 'claimed'))) AS lag,
      count(*) FILTER (WHERE status IN ('pending', 'claimed')) AS pending,
      count(*) FILTER (WHERE status = 'dead') AS dead
    FROM outbox_events
    WHERE status IN ('pending', 'claimed', 'dead')`);
  const row = result.rows[0];
  return {
    lagSeconds: Math.max(0, Math.round(Number(row?.lag ?? 0))),
    pending: Number(row?.pending ?? 0),
    dead: Number(row?.dead ?? 0),
  };
}
