/**
 * The email consumer (§6.5), at most once per recipient.
 *
 * It never holds a database transaction open during SMTP and never records
 * `processed_events` before the mail has gone:
 *
 * 1. Tx 1 resolves the recipients, inserts the missing `email_deliveries` rows
 *    (`ON CONFLICT DO NOTHING`), decides suppression (no address, preferences,
 *    quiet hours) and claims `pending`/`failed` rows by moving them to
 *    `sending`. It commits before anything is sent.
 * 2. Each claimed row is sent outside any transaction, then marked `sent` (the
 *    row id is the SMTP `Message-ID`) or `failed`.
 * 3. If any row failed, the job throws and BullMQ retries; a retry claims only
 *    `failed` rows, so a sent mail is never sent again.
 * 4. Only when every row of the event is final (`sent`, `suppressed` or
 *    `unknown`) is `processed_events` written.
 *
 * A crash between the claim and the mark leaves the row `sending`. Nothing
 * resends it: a nightly reconciliation turns `sending` rows older than an
 * hour into `unknown` and raises an alert.
 */
import {
  and,
  createRepository,
  emailDeliveries,
  eq,
  generateId,
  inArray,
  notificationPreferences,
  users,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { isEventProcessed, markEventProcessed } from "@repo/db/outbox";
import { emailAllowedByPreferences, type NotificationType } from "@repo/shared";
import type { ConsumerEvent } from "./envelope.js";
import { resolveDeliveries } from "./deliveries.js";

export const EMAIL_CONSUMER = "email";

/** What the worker needs to render and send one mail. */
export interface OutgoingEmail {
  /** `email_deliveries.id`: the SMTP Message-ID now, the provider idempotency key later. */
  readonly deliveryId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly to: string;
  readonly recipientName: string;
  readonly subject: string;
  readonly body: string;
  /** Relative to the workspace origin. */
  readonly linkUrl: string;
  readonly notificationType: NotificationType;
}

export interface EmailDeps {
  readonly db: Database;
  readonly deliver: (email: OutgoingEmail) => Promise<{ messageId?: string }>;
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
}

export interface EmailResult {
  /** False when the event had already been processed. */
  readonly processed: boolean;
  readonly sent: number;
  readonly suppressed: number;
  /** Rows another job holds in `sending`; this job leaves them alone. */
  readonly busy: number;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Final states: never sent again. `unknown` is a mail that may or may not have gone out. */
const FINAL = ["sent", "suppressed", "unknown"] as const;

interface Claim {
  readonly id: string;
  readonly out: Omit<OutgoingEmail, "deliveryId">;
}

async function claim(repo: ScopedRepository, event: ConsumerEvent, now: Date): Promise<{ claims: Claim[]; suppressed: number }> {
  const eventId = BigInt(event.eventId);
  const deliveries = (await resolveDeliveries(repo, event)).filter((d) => d.email);
  const wanted = new Map(deliveries.map((d) => [`${d.userId}:${d.type}`, d]));

  if (deliveries.length > 0) {
    await repo
      .insert(emailDeliveries)
      .values(
        deliveries.map((d) => ({
          id: generateId(),
          eventId,
          recipientKind: "user" as const,
          recipient: d.userId,
          template: d.type,
        })),
      )
      .onConflictDoNothing();
  }

  const open = await repo
    .select()
    .from(emailDeliveries)
    .where(and(eq(emailDeliveries.eventId, eventId), inArray(emailDeliveries.status, ["pending", "failed"])))
    .for("update");

  const claims: Claim[] = [];
  let suppressed = 0;
  for (const row of open) {
    const delivery = wanted.get(`${row.recipient}:${row.template}`);
    let reason: string | null = null;
    let address = "";
    let name = "";
    if (!delivery) {
      reason = "the recipient can no longer see the item";
    } else {
      const [user] = await repo
        .select({ email: users.email, name: users.name, deletedAt: users.deletedAt })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.userId, row.recipient))
        .limit(1);
      const [prefs] = await repo
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, row.recipient))
        .limit(1);
      if (!user || user.deletedAt || !user.email.includes("@")) reason = "the recipient has no deliverable address";
      else if (!emailAllowedByPreferences(delivery.type, prefs, now)) reason = "suppressed by notification preferences or quiet hours";
      else {
        address = user.email;
        name = user.name;
      }
    }

    if (reason || !delivery) {
      await repo
        .update(emailDeliveries)
        .set({ status: "suppressed", lastError: reason, updatedAt: now })
        .where(eq(emailDeliveries.id, row.id));
      suppressed++;
      continue;
    }
    await repo
      .update(emailDeliveries)
      .set({ status: "sending", attempts: row.attempts + 1, updatedAt: now })
      .where(eq(emailDeliveries.id, row.id));
    claims.push({
      id: row.id,
      out: {
        workspaceId: event.workspaceId,
        userId: row.recipient,
        to: address,
        recipientName: name,
        subject: delivery.title,
        body: delivery.body,
        linkUrl: delivery.linkUrl,
        notificationType: delivery.type,
      },
    });
  }
  return { claims, suppressed };
}

export async function consumeEmail(deps: EmailDeps, event: ConsumerEvent): Promise<EmailResult> {
  const log = deps.log ?? console.error;
  const now = deps.now ?? (() => new Date());
  if (await isEventProcessed(deps.db, EMAIL_CONSUMER, event.eventId)) {
    return { processed: false, sent: 0, suppressed: 0, busy: 0 };
  }
  const scope = createRepository(deps.db).systemScope(event.workspaceId, `consumer ${EMAIL_CONSUMER}`);

  // Tx 1: rows in, suppression decided, rows claimed. Committed before any SMTP.
  const { claims, suppressed } = await scope.transaction((tx) => claim(tx, event, now()));

  let sent = 0;
  const failures: string[] = [];
  for (const item of claims) {
    let messageId: string | undefined;
    try {
      ({ messageId } = await deps.deliver({ deliveryId: item.id, ...item.out }));
    } catch (error) {
      const message = errorMessage(error);
      failures.push(message);
      await scope
        .update(emailDeliveries)
        .set({ status: "failed", lastError: message.slice(0, 2000), updatedAt: now() })
        .where(eq(emailDeliveries.id, item.id));
      log(`[worker] Email ${item.id} for event ${event.eventId} failed: ${message}`);
      continue;
    }
    sent++;
    await scope
      .update(emailDeliveries)
      .set({ status: "sent", providerMessageId: messageId ?? null, sentAt: now(), lastError: null, updatedAt: now() })
      .where(eq(emailDeliveries.id, item.id));
  }

  if (failures.length > 0) throw new Error(`${failures.length} of ${claims.length} email(s) failed: ${failures[0]}`);

  const rows = await scope.select({ status: emailDeliveries.status }).from(emailDeliveries).where(eq(emailDeliveries.eventId, BigInt(event.eventId)));
  const busy = rows.filter((r) => !(FINAL as readonly string[]).includes(r.status)).length;
  if (busy === 0) await markEventProcessed(deps.db, EMAIL_CONSUMER, event.eventId);
  return { processed: busy === 0, sent, suppressed, busy };
}
