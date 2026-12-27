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
 *    A conversation (chat, the comments of a version) mails each person once in
 *    ten minutes; the Inbox has the rest.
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
  gt,
  inArray,
  isNotNull,
  notificationPreferences,
  notifications,
  outboxEvents,
  users,
  workspaceMembers,
  type Database,
  type ScopedRepository,
} from "@repo/db";
import { isEventProcessed, markEventProcessed } from "@repo/db/outbox";
import { emailAllowedByPreferences, type NotificationType } from "@repo/shared";
import type { ConsumerEvent } from "./envelope.js";
import { conversationOf, resolveDeliveries, resolveGuestMails, type GuestMail, type ResolvedDelivery } from "./deliveries.js";
import { CONVERSATION_WINDOW_MS, lockRecipients } from "./recipients.js";

export const EMAIL_CONSUMER = "email";

/** What the worker needs to render and send one mail. */
export type OutgoingEmail = {
  /** `email_deliveries.id`: the SMTP Message-ID now, the provider idempotency key later. */
  readonly deliveryId: string;
  readonly workspaceId: string;
  readonly to: string;
  readonly recipientName: string;
  readonly subject: string;
  readonly body: string;
  readonly notificationType: NotificationType;
} & (
  | {
      readonly userId: string;
      /** Relative to the workspace origin. */
      readonly linkUrl: string;
      readonly guest?: undefined;
    }
  | {
      readonly userId: null;
      /** The share link, by the key its address is written with. */
      readonly guest: { readonly shareLinkId: string; readonly tokenKeyId: string; readonly hasPasscode: boolean };
    }
);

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

type Unsent = OutgoingEmail extends infer Mail ? (Mail extends unknown ? Omit<Mail, "deliveryId"> : never) : never;

interface Claim {
  readonly id: string;
  readonly out: Unsent;
}

/** One mail the event calls for: its row, and what to send or why not. */
interface Wanted {
  readonly row: Pick<typeof emailDeliveries.$inferInsert, "recipientKind" | "recipient" | "template" | "shareLinkId">;
  readonly prepare: () => Promise<Unsent | string>;
}

/** Who has just been mailed about the event's conversation, as `recipient:template`. */
async function justMailed(repo: ScopedRepository, event: ConsumerEvent, userIds: readonly string[], now: Date): Promise<Set<string>> {
  const conversation = conversationOf(event);
  if (conversation === null || userIds.length === 0) return new Set();
  // Two events of one conversation take turns, or both would find no mail yet.
  await lockRecipients(repo, userIds);
  const rows = await repo
    .select({ recipient: emailDeliveries.recipient, template: emailDeliveries.template, type: outboxEvents.type, payload: outboxEvents.payload })
    .from(emailDeliveries)
    .innerJoin(outboxEvents, eq(outboxEvents.id, emailDeliveries.eventId))
    .where(
      and(
        inArray(emailDeliveries.recipient, [...userIds]),
        inArray(emailDeliveries.status, ["sending", "sent", "unknown"]),
        gt(emailDeliveries.createdAt, new Date(now.getTime() - CONVERSATION_WINDOW_MS)),
      ),
    );
  return new Set(rows.filter((row) => conversationOf(row) === conversation).map((row) => `${row.recipient}:${row.template}`));
}

/** Whose Inbox item of this mention was read while the mail waited. */
async function readMeanwhile(repo: ScopedRepository, event: ConsumerEvent): Promise<Set<string>> {
  if (event.type !== "comment.mentioned") return new Set();
  const rows = await repo
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(and(eq(notifications.sourceEventId, BigInt(event.eventId)), isNotNull(notifications.readAt)));
  return new Set(rows.map((row) => row.userId));
}

function toMember(repo: ScopedRepository, delivery: ResolvedDelivery, now: Date, mailed: ReadonlySet<string>, read: ReadonlySet<string>): Wanted {
  const { userId } = delivery;
  return {
    row: { recipientKind: "user", recipient: userId, template: delivery.type },
    prepare: async () => {
      if (read.has(userId)) return "read in the Inbox before the mail was due";
      if (mailed.has(`${userId}:${delivery.type}`)) return "mailed about this conversation in the last ten minutes";
      const [user] = await repo
        .select({ email: users.email, name: users.name, deletedAt: users.deletedAt })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.userId, userId))
        .limit(1);
      const [prefs] = await repo.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId)).limit(1);
      if (!user || user.deletedAt || !user.email.includes("@")) return "the recipient has no deliverable address";
      if (!emailAllowedByPreferences(delivery.type, prefs, now)) return "suppressed by notification preferences or quiet hours";
      return {
        workspaceId: repo.workspaceId,
        userId,
        to: user.email,
        recipientName: user.name,
        subject: delivery.title,
        body: delivery.body,
        linkUrl: delivery.linkUrl,
        notificationType: delivery.type,
      };
    },
  };
}

function toGuest(repo: ScopedRepository, mail: GuestMail): Wanted {
  const { shareLinkId, tokenKeyId, hasPasscode } = mail;
  return {
    row: { recipientKind: "email", recipient: mail.email, template: mail.type, shareLinkId },
    prepare: async () =>
      mail.stopped
        ? "the recipient stopped these emails"
        : {
            workspaceId: repo.workspaceId,
            userId: null,
            guest: { shareLinkId, tokenKeyId, hasPasscode },
            to: mail.email,
            recipientName: "",
            subject: mail.title,
            body: mail.body,
            notificationType: mail.type,
          },
  };
}

async function claim(repo: ScopedRepository, event: ConsumerEvent, now: Date): Promise<{ claims: Claim[]; suppressed: number }> {
  const eventId = BigInt(event.eventId);
  const members = (await resolveDeliveries(repo, event)).filter((delivery) => delivery.email);
  const mailed = await justMailed(repo, event, members.map((delivery) => delivery.userId), now);
  const read = await readMeanwhile(repo, event);
  const mails = [
    ...members.map((delivery) => toMember(repo, delivery, now, mailed, read)),
    ...(await resolveGuestMails(repo, event)).map((mail) => toGuest(repo, mail)),
  ];
  const wanted = new Map(mails.map((mail) => [`${mail.row.recipient}:${mail.row.template}`, mail]));

  if (mails.length > 0) {
    await repo
      .insert(emailDeliveries)
      .values(mails.map((mail) => ({ id: generateId(), eventId, ...mail.row })))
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
    const out = (await wanted.get(`${row.recipient}:${row.template}`)?.prepare()) ?? "the recipient can no longer see the item";
    if (typeof out === "string") {
      await repo
        .update(emailDeliveries)
        .set({ status: "suppressed", lastError: out, updatedAt: now })
        .where(eq(emailDeliveries.id, row.id));
      suppressed++;
      continue;
    }
    await repo
      .update(emailDeliveries)
      .set({ status: "sending", attempts: row.attempts + 1, updatedAt: now })
      .where(eq(emailDeliveries.id, row.id));
    claims.push({ id: row.id, out });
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
