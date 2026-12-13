import { defineMachine, fail, pass, type Guard } from "../machine.js";
import type { VersionProcessingStatus } from "./version-processing.js";

/** §4.1 `review_status`. */
export const VERSION_REVIEW_STATUSES = [
  "draft",
  "in_review",
  "changes_requested",
  "internal_approved",
  "approved",
  "superseded",
] as const;
export type VersionReviewStatus = (typeof VERSION_REVIEW_STATUSES)[number];

export const VERSION_REVIEW_COMMANDS = [
  "open_internal_review",
  "open_client_review",
  "approve_final",
  "approve_internal",
  "request_changes",
  "return_to_draft",
  "return_to_internal_approved",
  "supersede",
] as const;
export type VersionReviewCommand = (typeof VERSION_REVIEW_COMMANDS)[number];

export type ReviewStage = "internal" | "client";

/**
 * Facts the review-status guards read. Each command reads only the fields
 * it needs; a missing field fails the guard.
 */
export interface VersionReviewContext {
  readonly processingStatus?: VersionProcessingStatus;
  /** Workspace toggle `requireInternalReview` (D2). */
  readonly requireInternalReview?: boolean;
  /** The completing request's `is_final` (D6). */
  readonly isFinal?: boolean;
  /** The completing request's stage. */
  readonly stage?: ReviewStage;
  /**
   * The version's review status when the closing request was opened
   * (`review_requests.status_before`, added in A4).
   */
  readonly statusBefore?: VersionReviewStatus;
}

type Ctx = VersionReviewContext | undefined;

const ready: Guard<Ctx> = (context) =>
  context?.processingStatus === "ready" ? pass : fail("version_not_ready");

const readyWithoutInternalReview: Guard<Ctx> = (context, actor) => {
  const verdict = ready(context, actor);
  if (!verdict.ok) return verdict;
  return context?.requireInternalReview === false ? pass : fail("internal_review_required");
};

const isFinal: Guard<Ctx> = (context) =>
  context?.isFinal === true ? pass : fail("request_not_final");

const isInternalNonFinal: Guard<Ctx> = (context) =>
  context?.stage === "internal" && context.isFinal === false
    ? pass
    : fail("not_a_non_final_internal_request");

const statusBefore =
  (expected: VersionReviewStatus): Guard<Ctx> =>
  (context) =>
    context?.statusBefore === expected ? pass : fail(`status_before_not_${expected}`);

/**
 * Every review-status move is caused by a review-request command (§4.2), so
 * all rows are system-only.
 */
export const versionReviewMachine = defineMachine<VersionReviewStatus, VersionReviewCommand, Ctx>({
  name: "version.review",
  states: VERSION_REVIEW_STATUSES,
  commands: VERSION_REVIEW_COMMANDS,
  initial: "draft",
  terminal: ["approved", "superseded"],
  transitions: [
    { from: "draft", to: "in_review", command: "open_internal_review", actors: ["system"], guard: ready },
    {
      from: "internal_approved",
      to: "in_review",
      command: "open_client_review",
      actors: ["system"],
      guard: ready,
    },
    // Client review straight from draft only when D2 is switched off.
    {
      from: "draft",
      to: "in_review",
      command: "open_client_review",
      actors: ["system"],
      guard: readyWithoutInternalReview,
    },
    // Only a completed is_final approval sets terminal `approved`.
    { from: "in_review", to: "approved", command: "approve_final", actors: ["system"], guard: isFinal },
    {
      from: "in_review",
      to: "internal_approved",
      command: "approve_internal",
      actors: ["system"],
      guard: isInternalNonFinal,
    },
    // `changes_requested` is left only by `supersede`: the fix is a new version.
    { from: "in_review", to: "changes_requested", command: "request_changes", actors: ["system"] },
    // Cancel / expire: back to the status the version had when the request opened.
    {
      from: "in_review",
      to: "draft",
      command: "return_to_draft",
      actors: ["system"],
      guard: statusBefore("draft"),
    },
    {
      from: "in_review",
      to: "internal_approved",
      command: "return_to_internal_approved",
      actors: ["system"],
      guard: statusBefore("internal_approved"),
    },
    // A newer version reached `ready` (D7).
    {
      from: ["draft", "in_review", "changes_requested", "internal_approved"],
      to: "superseded",
      command: "supersede",
      actors: ["system"],
    },
  ],
});

/** The command that returns a version when its open request is cancelled or expires. */
export function versionReturnCommand(
  statusBefore: VersionReviewStatus,
): "return_to_draft" | "return_to_internal_approved" {
  if (statusBefore === "draft") return "return_to_draft";
  if (statusBefore === "internal_approved") return "return_to_internal_approved";
  throw new Error(`A request cannot open on a version in "${statusBefore}"`);
}
