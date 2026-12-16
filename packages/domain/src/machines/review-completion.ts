import type { ApprovalRule, ReviewRequestCommand } from "./review-request.js";
import type { ReviewStage, VersionReviewCommand } from "./version-review.js";

/** The DB stores `any` / `all`; the rule evaluator speaks `ANY` / `ALL`. */
export function toDomainRule(rule: "any" | "all"): ApprovalRule {
  return rule === "all" ? "ALL" : "ANY";
}

export interface CompletionPlanInput {
  readonly outcome: "approved" | "changes_requested";
  readonly stage: ReviewStage;
  readonly isFinal: boolean;
}

export interface CompletionPlan {
  readonly requestCommand: Extract<ReviewRequestCommand, "complete_approved" | "complete_changes_requested">;
  readonly versionCommand: Extract<VersionReviewCommand, "approve_final" | "approve_internal" | "request_changes">;
  /** The task move: `request_changes` when no other request is open, else recompute. */
  readonly taskEffect: "request_changes" | "recompute";
}

/**
 * §4.1 / §4.2: what a completed request does to its version and task. Only an
 * `is_final` approval is terminal; a non-final internal approval is
 * `internal_approved`. A non-final client-stage request cannot exist (D3, D6).
 */
export function completionPlan(input: CompletionPlanInput): CompletionPlan {
  if (input.outcome === "changes_requested") {
    return {
      requestCommand: "complete_changes_requested",
      versionCommand: "request_changes",
      taskEffect: "request_changes",
    };
  }
  if (input.isFinal) {
    return { requestCommand: "complete_approved", versionCommand: "approve_final", taskEffect: "recompute" };
  }
  if (input.stage === "internal") {
    return { requestCommand: "complete_approved", versionCommand: "approve_internal", taskEffect: "recompute" };
  }
  throw new Error("A client-stage request is always final (D3, D6)");
}
