import { defineMachine } from "../machine.js";

/** §4.2 */
export const REVIEW_REQUEST_STATUSES = [
  "open",
  "approved",
  "changes_requested",
  "cancelled",
  "superseded",
  "expired",
] as const;
export type ReviewRequestStatus = (typeof REVIEW_REQUEST_STATUSES)[number];

export const REVIEW_REQUEST_COMMANDS = [
  "complete_approved",
  "complete_changes_requested",
  "cancel",
  "supersede",
  "expire",
  "amend_reviewers",
] as const;
export type ReviewRequestCommand = (typeof REVIEW_REQUEST_COMMANDS)[number];

export const reviewRequestMachine = defineMachine<ReviewRequestStatus, ReviewRequestCommand>({
  name: "review_request",
  states: REVIEW_REQUEST_STATUSES,
  commands: REVIEW_REQUEST_COMMANDS,
  initial: "open",
  terminal: ["approved", "changes_requested", "cancelled", "superseded", "expired"],
  transitions: [
    // Completion follows `evaluateRule` after a decision is recorded.
    {
      from: "open",
      to: "approved",
      command: "complete_approved",
      actors: ["system"],
      effects: ["recompute_task"],
    },
    {
      from: "open",
      to: "changes_requested",
      command: "complete_changes_requested",
      actors: ["system"],
      effects: ["recompute_task"],
    },
    {
      from: "open",
      to: "cancelled",
      command: "cancel",
      actors: ["requester", "pm", "owner"],
      effects: ["audit", "recompute_task"],
    },
    {
      from: "open",
      to: "superseded",
      command: "supersede",
      actors: ["system"],
      effects: ["recompute_task"],
    },
    {
      from: "open",
      to: "expired",
      command: "expire",
      actors: ["system"],
      effects: ["recompute_task"],
    },
    {
      from: "open",
      to: "open",
      command: "amend_reviewers",
      // §4.2 "requester/PM": PM includes the owner, as in every other PM row (Q9, A5.1).
      actors: ["requester", "pm", "owner"],
      effects: ["audit"],
    },
  ],
});

export type ApprovalRule = "ANY" | "ALL";
export type DecisionValue = "approve" | "request_changes";

export interface RuleReviewer {
  /** `review_request_reviewers.id` */
  readonly id: string;
  /** False once the reviewer lost access to the project or grant. */
  readonly eligible: boolean;
}

export interface RuleDecision {
  readonly reviewerId: string;
  readonly decision: DecisionValue;
}

export interface RuleOutcome {
  readonly outcome: "open" | "approved" | "changes_requested";
  /** No eligible reviewer remains: the request stays open and the PM is notified. */
  readonly noEligibleReviewers: boolean;
}

/**
 * §4.2 approval rules. `decisions` are in the order they were recorded.
 * Decisions by ineligible reviewers do not count.
 */
export function evaluateRule(
  rule: ApprovalRule,
  reviewers: readonly RuleReviewer[],
  decisions: readonly RuleDecision[],
): RuleOutcome {
  const eligible = new Set(reviewers.filter((reviewer) => reviewer.eligible).map((r) => r.id));
  const counted = decisions.filter((decision) => eligible.has(decision.reviewerId));
  const noEligibleReviewers = eligible.size === 0;

  if (rule === "ANY") {
    const first = counted[0];
    if (!first) return { outcome: "open", noEligibleReviewers };
    return {
      outcome: first.decision === "approve" ? "approved" : "changes_requested",
      noEligibleReviewers,
    };
  }

  if (counted.some((decision) => decision.decision === "request_changes")) {
    return { outcome: "changes_requested", noEligibleReviewers };
  }
  const approvedBy = new Set(
    counted.filter((decision) => decision.decision === "approve").map((d) => d.reviewerId),
  );
  const everyoneApproved = !noEligibleReviewers && [...eligible].every((id) => approvedBy.has(id));
  return { outcome: everyoneApproved ? "approved" : "open", noEligibleReviewers };
}

/** The request command for an evaluated outcome, or null while it stays open. */
export function completionCommand(
  outcome: RuleOutcome["outcome"],
): "complete_approved" | "complete_changes_requested" | null {
  if (outcome === "approved") return "complete_approved";
  if (outcome === "changes_requested") return "complete_changes_requested";
  return null;
}
