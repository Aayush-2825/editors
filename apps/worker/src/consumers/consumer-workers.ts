/**
 * The BullMQ side of the outbox consumers (§6.4, §6.5). The handlers are
 * `@repo/events/consumers`; this file only wires them to their queues:
 * the relay adds one job per event, `evt-<id>`, with 8 attempts and
 * exponential backoff, done jobs kept 24 h and failed jobs kept.
 */
import type { ShareTokens } from "@repo/commands";
import { createRepository, eq, workspaces, type Database } from "@repo/db";
import {
  consumeEmail,
  consumeInbox,
  consumeRealtimeAccess,
  parseConsumerEvent,
  type OutgoingEmail,
} from "@repo/events/consumers";
import { CONSUMER_QUEUE_JOB_OPTIONS, EMAIL_QUEUE, INBOX_QUEUE, REALTIME_ACCESS_QUEUE } from "@repo/events";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { Redis } from "ioredis";
import { workspaceOrigin } from "../email/links.js";
import { renderEmailTemplate } from "../email/templates.js";
import type { MailTransport } from "../email/transport.js";
import type { RenderedEmail } from "../email/types.js";

export const CONSUMER_QUEUES = [INBOX_QUEUE, EMAIL_QUEUE, REALTIME_ACCESS_QUEUE] as const;

/** The producer side the relay publishes to; one queue per consumer. */
export function createConsumerQueues(connection: ConnectionOptions): Record<string, Queue> {
  return Object.fromEntries(
    CONSUMER_QUEUES.map((name) => [name, new Queue(name, { connection, defaultJobOptions: { ...CONSUMER_QUEUE_JOB_OPTIONS } })]),
  );
}

/** Renders the mail to a member or to a guest and sends it with the delivery id as Message-ID. */
export function createEmailDeliver(options: {
  readonly db: Database;
  readonly transport: MailTransport;
  readonly fromAddress: string;
  readonly appUrl: string;
  readonly rootDomain: string;
  readonly shareTokens: ShareTokens;
}) {
  const slugs = new Map<string, string>();
  const slugOf = async (workspaceId: string) => {
    const known = slugs.get(workspaceId);
    if (known) return known;
    const [row] = await createRepository(options.db)
      .systemScope(workspaceId, "email link")
      .select({ slug: workspaces.slug })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!row) throw new Error(`workspace ${workspaceId} not found`);
    slugs.set(workspaceId, row.slug);
    return row.slug;
  };
  return async (email: OutgoingEmail): Promise<{ messageId?: string }> => {
    const origin = workspaceOrigin(await slugOf(email.workspaceId), options);
    const send = (rendered: RenderedEmail, unsubscribeUrl?: string) =>
      options.transport.sendMail({
        from: options.fromAddress,
        to: email.to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        messageId: email.deliveryId,
        ...(unsubscribeUrl ? { unsubscribeUrl } : {}),
      });

    if (email.guest) {
      const { shareLinkId, tokenKeyId, hasPasscode } = email.guest;
      const token = options.shareTokens.token(shareLinkId, tokenKeyId);
      // The worker runs without a key the API made this link with: failed, retried, and shown in the registry.
      if (token === null) throw new Error("the key of this share link is not configured");
      const stopUrl = `${origin}/api/v1/notifications/unsubscribe/${options.shareTokens.stopEmailsToken(email.deliveryId)}`;
      const { to, subject, body } = email;
      const action = email.notificationType === "delivered" ? "Open the video" : "Open the review";
      return send(renderEmailTemplate({ type: "guest_notification", to, subject, body, hasPasscode, action, linkUrl: `${origin}/share/${token}`, stopUrl }), stopUrl);
    }

    return send(
      renderEmailTemplate({
        type: "notification_email",
        to: email.to,
        recipientName: email.recipientName,
        subject: email.subject,
        body: email.body,
        linkUrl: `${origin}${email.linkUrl}`,
        notificationType: email.notificationType,
        workspaceId: email.workspaceId,
        userId: email.userId,
      }),
    );
  };
}

export interface ConsumerWorkersOptions {
  readonly connection: ConnectionOptions;
  readonly db: Database;
  /** Used for the badge update and the access republish. */
  readonly redis: Redis;
  readonly deliver: (email: OutgoingEmail) => Promise<{ messageId?: string }>;
  readonly log?: (message: string) => void;
}

export function createConsumerWorkers(options: ConsumerWorkersOptions) {
  const publish = (channel: string, message: string) => options.redis.publish(channel, message);
  const base = { connection: options.connection, concurrency: 5 };
  return [
    new Worker(INBOX_QUEUE, async (job) => consumeInbox({ db: options.db, publish, log: options.log }, parseConsumerEvent(job.data)), base),
    new Worker(
      EMAIL_QUEUE,
      async (job) => consumeEmail({ db: options.db, deliver: options.deliver, log: options.log }, parseConsumerEvent(job.data)),
      base,
    ),
    new Worker(REALTIME_ACCESS_QUEUE, async (job) => consumeRealtimeAccess({ publish }, parseConsumerEvent(job.data)), base),
  ];
}
