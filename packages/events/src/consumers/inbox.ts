/**
 * The Inbox consumer (§6.5). One transaction through `runConsumer`: the
 * `processed_events` row, the recipients' access re-check and the
 * `notifications` rows commit together, so a duplicate delivery changes
 * nothing. The unique `(workspace, user, source_event, type)` index backs that
 * up if `processed_events` ever misses. The badge update goes out after commit.
 */
import { and, eq, generateId, gt, inArray, isNull, notifications, or, type Database, type ScopedRepository } from "@repo/db";
import { runConsumer } from "@repo/db/outbox";
import { NOTIFICATIONS_CHANNEL } from "@repo/shared";
import type { ConsumerEvent } from "./envelope.js";
import { resolveDeliveries, type ResolvedDelivery } from "./deliveries.js";
import { CONVERSATION_WINDOW_MS, lockRecipients } from "./recipients.js";

export const INBOX_CONSUMER = "inbox";

export type Publish = (channel: string, message: string) => Promise<unknown>;

export interface InboxDeps {
  readonly db: Database;
  /** Redis `publish`; best effort, the rows are already stored. */
  readonly publish?: Publish;
  readonly log?: (message: string) => void;
}

export interface InboxResult {
  /** False when the event had already been processed. */
  readonly processed: boolean;
  readonly inserted: number;
}

/**
 * The unread items this one takes the place of (F10): about the same thing, to
 * the same person, from the last ten minutes. Locked, as they may be read or
 * archived right now; what was acted on first is left alone.
 */
async function standing(repo: ScopedRepository, d: ResolvedDelivery, now: Date): Promise<string[]> {
  const rows = await repo
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, d.userId),
        eq(notifications.groupKey, d.groupKey),
        isNull(notifications.readAt),
        isNull(notifications.archivedAt),
        isNull(notifications.groupedIntoId),
        gt(notifications.createdAt, new Date(now.getTime() - CONVERSATION_WINDOW_MS)),
      ),
    )
    .orderBy(notifications.id)
    .for("update");
  return rows.map((row) => row.id);
}

export async function consumeInbox(deps: InboxDeps, event: ConsumerEvent): Promise<InboxResult> {
  const run = await runConsumer(deps.db, INBOX_CONSUMER, { id: event.eventId, workspaceId: event.workspaceId }, async (repo) => {
    const deliveries = await resolveDeliveries(repo, event);
    // Two events about one thing take turns, or each would miss the other's item.
    await lockRecipients(repo, deliveries.map((d) => d.userId));
    const stored: { userId: string; payload: Record<string, unknown> }[] = [];
    for (const d of deliveries) {
      const id = generateId();
      const createdAt = new Date();
      const older = await standing(repo, d, createdAt);
      const rows = await repo
        .insert(notifications)
        .values({
          id,
          userId: d.userId,
          type: d.type,
          title: d.title,
          body: d.body,
          linkUrl: d.linkUrl,
          actor: event.actor,
          projectId: d.projectId,
          targetType: d.targetType,
          targetId: d.targetId,
          targetUrl: d.linkUrl,
          action: event.type,
          groupKey: d.groupKey,
          sourceEventId: BigInt(event.eventId),
          createdAt,
        })
        .onConflictDoNothing()
        .returning({ id: notifications.id });
      if (rows.length === 0) continue;
      if (older.length > 0) {
        await repo
          .update(notifications)
          .set({ groupedIntoId: id })
          .where(or(inArray(notifications.id, older), inArray(notifications.groupedIntoId, older)));
      }
      stored.push({
        userId: d.userId,
        payload: { id, type: d.type, title: d.title, body: d.body, linkUrl: d.linkUrl, isRead: false, createdAt: createdAt.toISOString() },
      });
    }
    return stored;
  });
  if (!run.processed) return { processed: false, inserted: 0 };

  if (deps.publish) {
    const log = deps.log ?? console.error;
    for (const item of run.result) {
      try {
        await deps.publish(
          NOTIFICATIONS_CHANNEL,
          JSON.stringify({ workspaceId: event.workspaceId, userId: item.userId, notification: item.payload }),
        );
      } catch (error) {
        log(`[worker] Inbox badge update failed for event ${event.eventId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { processed: true, inserted: run.result.length };
}
