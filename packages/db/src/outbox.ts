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
import { and, eq, sql } from "drizzle-orm";
import { rawDatabase, type Database } from "./handle.js";
import { createRepository, type ScopedRepository } from "./repository/scoped.js";
import { processedEvents } from "./schema/index.js";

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


/** What a consumer needs to name an event: its id and its tenant. */
export interface ConsumerEventRef {
  /** bigint, serialised as a string (§6.4). */
  readonly id: string;
  readonly workspaceId: string;
}

export type ConsumerRun<T> = { readonly processed: false } | { readonly processed: true; readonly result: T };

/**
 * Runs an in-database consumer exactly once per event (§6.5): one transaction
 * inserts the `(consumer, event)` row in `processed_events` and, only if the
 * insert took, runs `work` with a workspace-scoped repository. The effects and
 * the processed row commit or roll back together, so a retry after a failure
 * starts clean and a duplicate delivery changes nothing.
 */
export async function runConsumer<T>(
  db: Database,
  consumer: string,
  event: ConsumerEventRef,
  work: (repo: ScopedRepository) => Promise<T>,
): Promise<ConsumerRun<T>> {
  return rawDatabase(db).transaction(async (tx) => {
    const inserted = await tx
      .insert(processedEvents)
      .values({ consumer, eventId: BigInt(event.id) })
      .onConflictDoNothing()
      .returning({ eventId: processedEvents.eventId });
    if (inserted.length === 0) return { processed: false } as const;
    const repo = createRepository(tx as unknown as Database).systemScope(event.workspaceId, `consumer ${consumer}`);
    return { processed: true, result: await work(repo) } as const;
  });
}

export async function isEventProcessed(db: Database, consumer: string, eventId: string): Promise<boolean> {
  const rows = await rawDatabase(db)
    .select({ eventId: processedEvents.eventId })
    .from(processedEvents)
    .where(and(eq(processedEvents.consumer, consumer), eq(processedEvents.eventId, BigInt(eventId))))
    .limit(1);
  return rows.length > 0;
}

/**
 * For a consumer whose effects cannot share a transaction (the email consumer
 * must not hold one open during SMTP): records the event as done once every
 * effect is final. Harmless if recorded twice.
 */
export async function markEventProcessed(db: Database, consumer: string, eventId: string): Promise<void> {
  await rawDatabase(db)
    .insert(processedEvents)
    .values({ consumer, eventId: BigInt(eventId) })
    .onConflictDoNothing();
}

export interface StaleEmailDelivery {
  readonly id: string;
  readonly workspaceId: string;
  readonly eventId: string;
  readonly recipient: string;
  readonly template: string;
}

/**
 * Nightly email reconciliation (§6.5): a delivery still `sending` after
 * `olderThanSeconds` means the worker died between the claim and the mark, so
 * nobody knows whether the mail went out. It becomes `unknown` and is never
 * resent (an Inbox row already exists; a duplicate mail is worse than a missing
 * one). The caller raises the alert.
 */
export async function markStaleEmailDeliveriesUnknown(
  db: Database,
  olderThanSeconds = 3600,
): Promise<StaleEmailDelivery[]> {
  const result = await rawDatabase(db).execute<{
    id: string;
    workspace_id: string;
    event_id: string | number | bigint;
    recipient: string;
    template: string;
  }>(sql`
    UPDATE email_deliveries
       SET status = 'unknown',
           last_error = 'still sending after ' || ${olderThanSeconds}::text || ' s: outcome unknown, not resent',
           updated_at = now()
     WHERE status = 'sending' AND updated_at < now() - make_interval(secs => ${olderThanSeconds})
     RETURNING id, workspace_id, event_id, recipient, template`);
  return result.rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    eventId: String(row.event_id),
    recipient: row.recipient,
    template: row.template,
  }));
}

export interface ReplayCandidate extends ClaimedOutboxEvent {
  readonly status: "published" | "dead";
}

export interface ReplayQuery {
  /** Event types the consumer's queue receives. */
  readonly types: readonly string[];
  readonly from: Date;
  readonly to?: Date;
  readonly workspaceId?: string;
  readonly includeDead: boolean;
  /** Leave out events this consumer already processed (`processed_events`). */
  readonly processedBy?: string;
}

/**
 * The events `pnpm events:replay` may redeliver: published ones (and dead ones
 * with `includeDead`) of the given types in the window, in outbox order. Rows
 * a consumer recorded as processed are left out. Rows carried over from the
 * A7a outbox keep their old payload keys (`legacyId`); the replay decides what
 * to do with them, not this query.
 */
export async function listReplayCandidates(db: Database, query: ReplayQuery): Promise<ReplayCandidate[]> {
  if (query.types.length === 0) return [];
  const list = (values: readonly string[]) => sql.join(values.map((value) => sql`${value}`), sql`, `);
  const statuses = query.includeDead ? ["published", "dead"] : ["published"];
  const result = await rawDatabase(db).execute<OutboxRow & { status: "published" | "dead" }>(sql`
    SELECT o.id, o.workspace_id, o.type, o.schema_version, o.aggregate_type, o.aggregate_id,
           o.aggregate_seq, o.actor, o.payload, o.attempts, o.occurred_at, o.status
      FROM outbox_events o
     WHERE o.status IN (${list(statuses)})
       AND o.type IN (${list(query.types)})
       AND o.occurred_at >= ${query.from.toISOString()}::timestamptz
       AND (${query.to ? query.to.toISOString() : null}::timestamptz IS NULL OR o.occurred_at <= ${query.to ? query.to.toISOString() : null}::timestamptz)
       AND (${query.workspaceId ?? null}::text IS NULL OR o.workspace_id = ${query.workspaceId ?? null}::text)
       AND (${query.processedBy ?? null}::text IS NULL OR NOT EXISTS (
             SELECT 1 FROM processed_events p WHERE p.consumer = ${query.processedBy ?? null}::text AND p.event_id = o.id))
     ORDER BY o.id`);
  return result.rows.map((row) => ({ ...toEvent(row), status: row.status }));
}

/** Dead events back to `pending`, so the relay delivers them to every subscribed consumer again. */
export async function reviveDeadEvents(db: Database, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await rawDatabase(db).execute(sql`
    UPDATE outbox_events
       SET status = 'pending', attempts = 0, next_attempt_at = now(), claimed_until = NULL, last_error = NULL
     WHERE status = 'dead' AND id IN (${sql.join(ids.map((id) => sql`${BigInt(id)}`), sql`, `)})`);
  return result.rowCount ?? 0;
}
