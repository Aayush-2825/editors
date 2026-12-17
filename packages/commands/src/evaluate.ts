import {
  asc,
  eq,
  reviewDecisions,
  reviewRequestReviewers,
  type ScopedRepository,
} from "@repo/db";
import { evaluateRule, toDomainRule } from "@repo/domain";
import type { RequestRow } from "./lock.js";

/** §4.2 rule evaluation over the request's seats and decisions (ineligible seats do not count). */
export async function evaluateRequest(tx: ScopedRepository, request: RequestRow) {
  const seats = await tx
    .select()
    .from(reviewRequestReviewers)
    .where(eq(reviewRequestReviewers.requestId, request.id));
  const decisions = await tx
    .select()
    .from(reviewDecisions)
    .where(eq(reviewDecisions.requestId, request.id))
    .orderBy(asc(reviewDecisions.createdAt), asc(reviewDecisions.id));
  const outcome = evaluateRule(
    toDomainRule(request.rule),
    seats.map((seat) => ({ id: seat.id, eligible: seat.state !== "ineligible" })),
    decisions.map((decision) => ({ reviewerId: decision.reviewerId, decision: decision.decision })),
  );
  return { seats, decisions, outcome };
}
