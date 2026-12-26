import { z } from "zod";
import { APPROVAL_RULES, REVIEW_DECISION_VALUES, REVIEW_STAGES } from "./review.js";
import type { ReviewSubjectKind } from "./scripts.js";
import { expectedRowVersionSchema } from "./statuses.js";

/** A reviewer seat in a request body: a member or client by user id, or a guest by email (§4.2). */
export const reviewerInputSchema = z.union([
  z.object({ userId: z.string().trim().min(1) }).strict(),
  z.object({ guestEmail: z.string().trim().toLowerCase().email() }).strict(),
]);
export type ReviewerInput = z.infer<typeof reviewerInputSchema>;

/** 409 on hiding a version from the client while a client-stage request is open on it (B3a). */
export const REVIEW_OPEN_CODE = "REVIEW_OPEN";
/** The fixed words for it, shown as they are by the API and the web. */
export const REVIEW_OPEN_REASON = "This version is in a client review. Cancel or finish the request before hiding it.";

/** `POST /videos/versions/:versionId/review-requests` (F3). */
export const createReviewRequestSchema = z.object({
  stage: z.enum(REVIEW_STAGES),
  rule: z.enum(APPROVAL_RULES).optional(),
  isFinal: z.boolean().optional(),
  reviewers: z.array(reviewerInputSchema).min(1).max(20),
  message: z.string().trim().max(2000).optional(),
  dueAt: z.string().datetime({ offset: true }).optional(),
  /** The version's `row_version` the caller saw. */
  expectedRowVersion: expectedRowVersionSchema,
  /** Client stage only: also show a hidden version to the client (Q2). Needs `set_client_visible`. */
  makeClientVisible: z.boolean().optional(),
});

/** `POST /videos/versions/:versionId/send-to-client` (B6-PLAN §5.1). A link is made or reused only for guests. */
export const sendToClientSchema = z.object({
  /** The version's `row_version` the caller saw. */
  expectedRowVersion: expectedRowVersionSchema,
  /** From `reviewer-candidates?stage=client`. */
  clientUserIds: z.array(z.string().trim().min(1)).max(20).default([]),
  guestEmails: z.array(z.string().trim().toLowerCase().email()).max(10).default([]),
  message: z.string().trim().max(2000).optional(),
  dueAt: z.string().datetime({ offset: true }).optional(),
  link: z
    .object({
      passcode: z.string().trim().min(4).max(64).optional(),
      expiresAt: z.string().datetime({ offset: true }).optional(),
      canComment: z.boolean().default(true),
      canDownload: z.boolean().default(false),
    })
    .default({ canComment: true, canDownload: false }),
});
export type SendToClientInput = z.infer<typeof sendToClientSchema>;
/** As it is sent: what has a default may be left out. */
export type SendToClientBody = z.input<typeof sendToClientSchema>;

/** `GET /videos/versions/:versionId/reviewer-candidates`. */
export const reviewerCandidatesQuerySchema = z.object({ stage: z.enum(REVIEW_STAGES) });

/** Someone a request of that stage would accept. Staff only; never an email (D1). */
export interface ReviewerCandidate {
  userId: string;
  name: string;
  role: string;
  kind: "team" | "client";
}

/**
 * `POST /review-requests/:requestId/decisions` (F5). `expectedRowVersion` is
 * optional here and checked only when sent (ARCHITECTURE §6.6, A6).
 */
export const decideReviewRequestSchema = z.object({
  decision: z.enum(REVIEW_DECISION_VALUES),
  reason: z.string().trim().max(2000).optional(),
  expectedRowVersion: expectedRowVersionSchema.optional(),
});

/** `POST /review-requests/:requestId/cancel`. */
export const cancelReviewRequestSchema = z.object({
  expectedRowVersion: expectedRowVersionSchema,
  reason: z.string().trim().max(500).optional(),
});

/** `PATCH /review-requests/:requestId/reviewers` (`amend_reviewers`, §4.2). */
export const amendReviewersSchema = z
  .object({
    add: z.array(reviewerInputSchema).max(20).optional(),
    /** `review_request_reviewers.id` of pending seats. */
    remove: z.array(z.string().trim().min(1)).max(20).optional(),
    expectedRowVersion: expectedRowVersionSchema,
  })
  .refine((body) => (body.add?.length ?? 0) + (body.remove?.length ?? 0) > 0, {
    message: "Add or remove at least one reviewer.",
  });

export type CreateReviewRequestInput = z.infer<typeof createReviewRequestSchema>;
export type DecideReviewRequestInput = z.infer<typeof decideReviewRequestSchema>;
export type CancelReviewRequestInput = z.infer<typeof cancelReviewRequestSchema>;
export type AmendReviewersInput = z.infer<typeof amendReviewersSchema>;

/** One seat as staff see it. Never sent to clients or guests (invariant 12). */
export interface StaffReviewerView {
  id: string;
  kind: "user" | "guest";
  userId: string | null;
  guestEmail: string | null;
  name: string;
  role: string | null;
  state: "pending" | "approved" | "changes_requested" | "ineligible";
}

/** `decisions` on the staff version response (B3a, Q5). Never sent to clients or guests. */
export interface StaffReviewDecisionView {
  requestId: string;
  stage: "internal" | "client";
  decision: "approve" | "request_changes";
  reason: string | null;
  /** `role` is null for guests and for people no longer in the workspace. */
  by: { name: string; role: string | null; kind: "member" | "client" | "guest" };
  createdAt: string;
}

/** What a request is about, whatever it is: the version, and what that is a version of. */
export interface ReviewSubjectView {
  kind: ReviewSubjectKind;
  id: string;
  containerId: string;
  title: string;
}

interface ReviewRequestFields {
  id: string;
  stage: "internal" | "client";
  rule: "any" | "all";
  isFinal: boolean;
  status: string;
  message: string | null;
  dueAt: string | null;
  requestedBy: { id: string; name: string };
  reviewers: StaffReviewerView[];
  rowVersion: number;
  subject: ReviewSubjectView;
}

/** `openRequest` on the staff version response and the command responses (§5.10): a video's. */
export interface StaffReviewRequestView extends ReviewRequestFields {
  versionId: string;
}
/** The same for anything else, which `subject` alone names. */
export interface OtherReviewRequestView extends ReviewRequestFields {
  versionId: null;
}
export type AnyReviewRequestView = StaffReviewRequestView | OtherReviewRequestView;
