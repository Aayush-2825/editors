/** `GET /review-queue`: deliverables by review state, across the projects the caller may see. */
import { z } from "zod";
import { pageQuerySchema } from "./pagination.js";
import type { ReviewStatus } from "./review.js";

export const REVIEW_QUEUE_VIEWS = ["needs_review", "revisions", "ready_for_client", "approved", "delivered"] as const;
export type ReviewQueueView = (typeof REVIEW_QUEUE_VIEWS)[number];

/** Postgres refuses a NUL in text with a 500; refuse it here. */
const idFilter = z.string().min(1).max(200).refine((value) => !value.includes("\0"));

export const reviewQueueQuerySchema = pageQuerySchema.extend({
  view: z.enum(REVIEW_QUEUE_VIEWS).default("needs_review"),
  /** `me`, `none` (unassigned) or a user id. */
  assigneeId: idFilter.optional(),
  clientId: idFilter.optional(),
  /** Only requests where the caller holds a pending seat. */
  reviewer: z.literal("me").optional(),
});
export type ReviewQueueQuery = z.infer<typeof reviewQueueQuerySchema>;

export interface ReviewQueueRef {
  id: string;
  name: string;
}

export interface ReviewQueueItem {
  deliverableId: string;
  name: string;
  projectId: string;
  projectName: string;
  client: ReviewQueueRef | null;
  /** The deliverable's current version. */
  version: {
    id: string;
    versionNumber: number;
    durationFrames: number | null;
    fpsNum: number | null;
    fpsDen: number | null;
    posterUrl: string | null;
  };
  status: ReviewStatus;
  waitingOn: "client" | "team" | null;
  waitingSince: string | null;
  /** The open request's due date, else the task's. */
  dueAt: string | null;
  /** The task's assignee. */
  assignee: ReviewQueueRef | null;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  nextCursor: string | null;
  /** Rows of each view under the same filters. */
  counts: Record<ReviewQueueView, number>;
  /** Over every view, whatever the filters. `clients` is empty except for owners and project managers. */
  facets: { assignees: ReviewQueueRef[]; clients: ReviewQueueRef[] };
}
