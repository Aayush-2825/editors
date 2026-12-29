/**
 * Where the relay sends each event type (§6.4). One BullMQ queue per
 * destination. BullMQ refuses custom job ids that are all digits or contain
 * `:`, so an event's job id is `evt-<id>`; a duplicate add of the same event
 * collapses into the job already there. The transcode queue keeps
 * `jobId = versionId`, as in A7a, so two requests for one version share a job.
 *
 * Consumers: the Inbox, email and realtime-access queues (A8b). Events
 * published before a consumer existed are delivered by `pnpm events:replay`.
 */
import type { EventType } from "./catalogue.js";

/** The worker's transcode queue (apps/worker `VIDEO_TRANSCODE_QUEUE_NAME`). */
export const TRANSCODE_QUEUE = "video-transcode" as const;

/** Previews of raw footage; behind the transcodes (apps/worker `preview-worker.ts`). */
export const PREVIEW_QUEUE = "raw-preview" as const;

/** Renditions of storyboard frame images (apps/worker `storyboard-image.ts`). */
export const STORYBOARD_IMAGE_QUEUE = "storyboard-image" as const;
/** PDFs of published board versions (apps/worker `storyboard-pdf.ts`). */
export const STORYBOARD_EXPORT_QUEUE = "storyboard-export" as const;

export const INBOX_QUEUE = "inbox" as const;
export const EMAIL_QUEUE = "email" as const;
export const REALTIME_ACCESS_QUEUE = "realtime-access" as const;

/** The consumer queues' job options (A8 plan §4): retried 8 times with backoff, done jobs kept 24 h, failed kept. */
export const CONSUMER_QUEUE_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: "exponential", delay: 5_000 },
  removeOnComplete: { age: 24 * 60 * 60 },
  removeOnFail: false,
} as const;

export interface RouteEvent {
  readonly id: string;
  readonly payload: Record<string, unknown>;
}

export interface Destination {
  readonly queue: string;
  readonly jobName: string;
  readonly jobId: (event: RouteEvent) => string;
  /** The job waits this long before a consumer takes it. */
  readonly delayMs?: number;
  /** The job data; defaults to the whole event. */
  readonly data?: (event: RouteEvent) => Record<string, unknown>;
}

export const eventJobId = (event: Pick<RouteEvent, "id">) => `evt-${event.id}`;

const toQueue = (queue: string, jobName: string): Destination => ({ queue, jobName, jobId: eventJobId });
const inbox = toQueue(INBOX_QUEUE, "inbox");
const email = toQueue(EMAIL_QUEUE, "email");

/** A mention is mailed only if its Inbox item is still unread after this (CONVERSATIONS-PLAN §6). */
export const MENTION_EMAIL_DELAY_MS = 10 * 60_000;

export const ROUTES: Partial<Record<EventType, readonly Destination[]>> = {
  "version.transcode_requested": [
    {
      queue: TRANSCODE_QUEUE,
      jobName: "transcode",
      jobId: (event) => String(event.payload.versionId),
      data: (event) => event.payload,
    },
  ],
  "project_file.preview_requested": [
    {
      queue: PREVIEW_QUEUE,
      jobName: "preview",
      jobId: (event) => String(event.payload.projectFileId),
      data: (event) => event.payload,
    },
  ],
  // One job for each upload or retry, so a retry is not folded into the job that failed.
  "storyboard.export_requested": [
    { queue: STORYBOARD_EXPORT_QUEUE, jobName: "render", jobId: eventJobId, data: (event) => event.payload },
  ],
  "storyboard.image_uploaded": [
    { queue: STORYBOARD_IMAGE_QUEUE, jobName: "render", jobId: eventJobId, data: (event) => event.payload },
  ],
  "review.requested": [inbox, email],
  // Guests only: a client contact is told by their seat, through `review.requested`.
  "delivery.sent_to_client": [email],
  "deliverable.delivered": [inbox, email],
  "review.decided": [inbox],
  "review.completed": [inbox, email],
  "review.cancelled": [inbox],
  "review.superseded": [inbox],
  "review.reviewers_amended": [inbox, email],
  "review.no_eligible_reviewers": [inbox],
  "version.ready": [inbox],
  "version.failed": [inbox],
  "project.access_requested": [inbox],
  "project.access_decided": [inbox],
  "workspace.storage_level_raised": [inbox, email],
  "task.assigned": [inbox, email],
  "comment.created": [inbox, email],
  "comment.mentioned": [inbox, { ...email, delayMs: MENTION_EMAIL_DELAY_MS }],
  "chat.message_created": [inbox, email],
  "raw.assigned": [inbox],
  "billing.invoice_issued": [inbox, email],
  "billing.payment_confirmed": [inbox, email],
  "billing.payment_failed": [inbox],
  "billing.payment_due": [inbox],
  "billing.grace_reminder": [inbox, email],
  "billing.invoice_voided": [inbox],
  "billing.grace_extended": [inbox],
  "workspace.grace_ended": [inbox],
  /** Writes to anyone only when the manager ticked "Tell the client". */
  "canvas.published": [inbox, email],
  "workspace.status_changed": [toQueue(REALTIME_ACCESS_QUEUE, "access")],
  "member.access_changed": [toQueue(REALTIME_ACCESS_QUEUE, "access")],
};

/** The event types a consumer queue receives, for `events:replay`. */
export const typesForQueue = (queue: string): EventType[] =>
  (Object.entries(ROUTES) as [EventType, readonly Destination[]][])
    .filter(([, destinations]) => destinations.some((d) => d.queue === queue))
    .map(([type]) => type);

export function destinationsFor(type: EventType): readonly Destination[] {
  return ROUTES[type] ?? [];
}
