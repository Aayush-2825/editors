/**
 * Where the relay sends each event type (§6.4). One BullMQ queue per
 * destination. BullMQ refuses custom job ids that are all digits or contain
 * `:`, so an event's job id is `evt-<id>`; a duplicate add of the same event
 * collapses into the job already there. The transcode queue keeps
 * `jobId = versionId`, as in A7a, so two requests for one version share a job.
 *
 * A8a routes only the transcode request. The Inbox, email and realtime
 * consumers arrive in A8b and are added here; `pnpm events:replay` (A8b)
 * delivers events published before their consumer existed.
 */
import type { EventType } from "./catalogue.js";

/** The worker's transcode queue (apps/worker `VIDEO_TRANSCODE_QUEUE_NAME`). */
export const TRANSCODE_QUEUE = "video-transcode" as const;

export interface RouteEvent {
  readonly id: string;
  readonly payload: Record<string, unknown>;
}

export interface Destination {
  readonly queue: string;
  readonly jobName: string;
  readonly jobId: (event: RouteEvent) => string;
  /** The job data; defaults to the whole event. */
  readonly data?: (event: RouteEvent) => Record<string, unknown>;
}

export const eventJobId = (event: Pick<RouteEvent, "id">) => `evt-${event.id}`;

export const ROUTES: Partial<Record<EventType, readonly Destination[]>> = {
  "version.transcode_requested": [
    {
      queue: TRANSCODE_QUEUE,
      jobName: "transcode",
      jobId: (event) => String(event.payload.versionId),
      data: (event) => event.payload,
    },
  ],
};

export function destinationsFor(type: EventType): readonly Destination[] {
  return ROUTES[type] ?? [];
}
