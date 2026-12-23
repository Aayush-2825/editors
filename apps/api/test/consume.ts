/**
 * Runs the outbox consumers over events already in `outbox_events`, the way the
 * worker does after the relay: the same handlers from `@repo/events/consumers`,
 * fed the envelope the relay would put on the queue.
 */
import { notifications, outboxEvents, inArray, eq, and, type DbClientHandle } from "@repo/db/testing";
import { EMAIL_QUEUE, eventEnvelope, INBOX_QUEUE, typesForQueue } from "@repo/events";
import {
  consumeEmail,
  consumeInbox,
  parseConsumerEvent,
  type ConsumerEvent,
  type EmailResult,
  type InboxResult,
  type OutgoingEmail,
} from "@repo/events/consumers";

type Row = typeof outboxEvents.$inferSelect;

export function envelopeOf(row: Row) {
  return eventEnvelope(
    {
      id: String(row.id),
      workspaceId: row.workspaceId,
      type: row.type,
      schemaVersion: row.schemaVersion,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      aggregateSeq: row.aggregateSeq,
      actor: row.actor,
      payload: row.payload,
      attempts: 1,
      occurredAt: row.occurredAt,
    },
    row.payload,
  );
}

export const consumerEventOf = (row: Row): ConsumerEvent => parseConsumerEvent(envelopeOf(row));

export function eventRows(handle: DbClientHandle, aggregateIds: readonly string[], types?: readonly string[]) {
  return handle.db
    .select()
    .from(outboxEvents)
    .where(inArray(outboxEvents.aggregateId, [...aggregateIds]))
    .orderBy(outboxEvents.id)
    .then((rows) => (types ? rows.filter((row) => types.includes(row.type)) : rows));
}

/** Delivers each event the Inbox queue is routed, in outbox order. */
export async function runInbox(
  handle: DbClientHandle,
  aggregateIds: readonly string[],
  publish?: (channel: string, message: string) => Promise<unknown>,
): Promise<InboxResult[]> {
  const results: InboxResult[] = [];
  for (const row of await eventRows(handle, aggregateIds, typesForQueue(INBOX_QUEUE))) {
    results.push(await consumeInbox({ db: handle.db, publish }, consumerEventOf(row)));
  }
  return results;
}

/** Delivers every event of a workspace, to the Inbox and by mail; what was delivered before is not again. */
export async function deliverAll(handle: DbClientHandle, workspaceId: string, deliver: (email: OutgoingEmail) => void = () => undefined) {
  const rows = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.workspaceId, workspaceId)).orderBy(outboxEvents.id);
  const [inbox, email] = [typesForQueue(INBOX_QUEUE) as string[], typesForQueue(EMAIL_QUEUE) as string[]];
  for (const row of rows) {
    if (inbox.includes(row.type)) await consumeInbox({ db: handle.db }, consumerEventOf(row));
    if (!email.includes(row.type)) continue;
    await consumeEmail({ db: handle.db, deliver: async (mail) => (deliver(mail), {}), log: () => undefined }, consumerEventOf(row));
  }
}

export const inboxOf = (handle: DbClientHandle, userId: string, type?: string) =>
  handle.db
    .select()
    .from(notifications)
    .where(type ? and(eq(notifications.userId, userId), eq(notifications.type, type as never)) : eq(notifications.userId, userId));

export interface SentMail {
  readonly deliveryId: string;
  readonly userId: string;
  readonly to: string;
}

/** Delivers each event of the aggregates to the email consumer; `deliver` stands in for SMTP. */
export async function runEmail(
  handle: DbClientHandle,
  aggregateIds: readonly string[],
  deliver: (email: OutgoingEmail) => Promise<{ messageId?: string }>,
  now?: () => Date,
): Promise<EmailResult[]> {
  const results: EmailResult[] = [];
  for (const row of await eventRows(handle, aggregateIds, typesForQueue(EMAIL_QUEUE))) {
    results.push(await consumeEmail({ db: handle.db, deliver, now, log: () => undefined }, consumerEventOf(row)));
  }
  return results;
}
