import { reviewRequests, type ScopedRepository } from "@repo/db";
import {
  completionPlan,
  reviewRequestMachine,
  SYSTEM_ACTOR,
  versionReturnCommand,
  versionReviewMachine,
  type Actor,
} from "@repo/domain";
import type { EarningOutcome } from "@repo/events";
import { writeReviewAudit, type ReviewAuditSource } from "./audit.js";
import { appendEvent, eventActorOf } from "./events.js";
import type { DeliverableRow, RequestRow, ReviewChain, VersionRow } from "./lock.js";
import { subjectOf, type TaskSnapshot } from "./subject.js";

export interface RequestClosure {
  readonly request: RequestRow;
  readonly version: VersionRow;
  readonly deliverable: DeliverableRow;
  readonly task: TaskSnapshot;
  /** What a final approval did to the ledger (D6); null otherwise. */
  readonly earning?: EarningOutcome;
}

/** Why a request completed, for `review.completed`. */
export type CompletionCause = "decision" | "seat_ineligible" | "reviewers_amended";

type OpenChain = ReviewChain & { readonly request: RequestRow };

async function finish(
  tx: ScopedRepository,
  chain: OpenChain,
  request: RequestRow,
  version: VersionRow,
): Promise<RequestClosure> {
  const subject = subjectOf(chain);
  const { deliverable } = await subject.syncMirror(tx, chain);
  return { request, version, deliverable, task: await subject.task(tx, chain) };
}

/**
 * A rule outcome closes the request (§4.2): request, version and its container's
 * mirror, what the subject makes of it (a video: the task, and the D6 earning when a
 * final request is approved), the audit row and `review.completed`, all in the
 * caller's transaction (§6.1).
 */
export async function completeRequest(
  tx: ScopedRepository,
  chain: OpenChain,
  outcome: "approved" | "changes_requested",
  source: ReviewAuditSource,
  cause: CompletionCause = "decision",
): Promise<RequestClosure> {
  const subject = subjectOf(chain);
  const { request, version } = chain;
  const plan = completionPlan({ outcome, stage: request.stage, isFinal: request.isFinal });

  const requestMove = reviewRequestMachine.transition({
    from: request.status,
    command: plan.requestCommand,
    actor: SYSTEM_ACTOR,
  });
  const versionMove = versionReviewMachine.transition({
    from: version.reviewStatus,
    command: plan.versionCommand,
    actor: SYSTEM_ACTOR,
    context: { ...subject.openContext(chain), stage: request.stage, isFinal: request.isFinal },
  });

  const closedRequest = await tx.updateVersioned(reviewRequests, {
    id: request.id,
    expectedRowVersion: request.rowVersion,
    set: { status: requestMove.to, closedAt: new Date(), updatedAt: new Date() },
  });
  const updatedVersion = await subject.moveVersion(tx, chain, { reviewStatus: versionMove.to });
  const closure = await finish(tx, chain, closedRequest, updatedVersion);
  const earning = await subject.afterComplete(
    tx,
    chain,
    { outcome, requestId: request.id, isFinal: request.isFinal, taskEffect: plan.taskEffect },
    source,
  );

  await writeReviewAudit(tx, source, {
    action: "review_request.completed",
    targetType: "review_request",
    targetId: request.id,
    metadata: {
      outcome,
      stage: request.stage,
      isFinal: request.isFinal,
      versionId: version.id,
      request: { from: request.status, to: requestMove.to },
      version: { from: version.reviewStatus, to: versionMove.to },
      ...subject.mirrorChange(chain, { ...chain, deliverable: closure.deliverable }),
      cause,
      earning,
    },
  });
  await appendEvent(tx, {
    type: "review.completed",
    aggregate: { id: closedRequest.id, seq: closedRequest.eventSeq },
    actor: eventActorOf(source),
    payload: {
      ...subject.ref(request, chain),
      outcome,
      stage: request.stage,
      isFinal: request.isFinal,
      cause,
      earning,
    },
  });
  return { ...closure, task: await subject.task(tx, chain), earning };
}

/**
 * Cancel or expire an open request: the version goes back to the status it had
 * when the request opened (§4.1), and the subject follows (a video: its task).
 */
export async function closeRequestUndecided(
  tx: ScopedRepository,
  chain: OpenChain,
  command: "cancel" | "expire",
  actor: Actor,
  source: ReviewAuditSource,
  reason?: string,
): Promise<RequestClosure> {
  const subject = subjectOf(chain);
  const { request, version } = chain;
  const requestMove = reviewRequestMachine.transition({ from: request.status, command, actor });
  const versionMove = versionReviewMachine.transition({
    from: version.reviewStatus,
    command: versionReturnCommand(request.statusBefore),
    actor: SYSTEM_ACTOR,
    context: { statusBefore: request.statusBefore },
  });

  const closedRequest = await tx.updateVersioned(reviewRequests, {
    id: request.id,
    expectedRowVersion: request.rowVersion,
    set: { status: requestMove.to, closedAt: new Date(), updatedAt: new Date() },
  });
  const updatedVersion = await subject.moveVersion(tx, chain, { reviewStatus: versionMove.to });
  const closure = await finish(tx, chain, closedRequest, updatedVersion);
  await subject.afterChange(tx, chain, { ...source, cause: "request_cancelled" });
  await writeReviewAudit(tx, source, {
    action: "review_request.cancelled",
    targetType: "review_request",
    targetId: request.id,
    metadata: {
      command,
      ...(reason ? { reason } : {}),
      versionId: version.id,
      request: { from: request.status, to: requestMove.to },
      version: { from: version.reviewStatus, to: versionMove.to },
    },
  });
  await appendEvent(tx, {
    type: "review.cancelled",
    aggregate: { id: closedRequest.id, seq: closedRequest.eventSeq },
    actor: eventActorOf(source),
    payload: { ...subject.ref(request, chain), command, reason: reason ?? null },
  });
  return { ...closure, task: await subject.task(tx, chain) };
}

/**
 * A newer version is there (D7): this one is superseded, and so is its open request.
 * Returns the version as it is now and the request it closed; a version that is already
 * at its end stays as it is.
 */
export async function supersedeVersion(
  tx: ScopedRepository,
  chain: ReviewChain,
  byVersionId: string,
  source: ReviewAuditSource,
): Promise<{ readonly version: VersionRow; readonly requestId: string | null }> {
  const subject = subjectOf(chain);
  const { request, version } = chain;
  if (!versionReviewMachine.allowedCommands(version.reviewStatus, SYSTEM_ACTOR).includes("supersede")) {
    return { version, requestId: null };
  }
  const move = versionReviewMachine.transition({ from: version.reviewStatus, command: "supersede", actor: SYSTEM_ACTOR });
  if (request) {
    const requestMove = reviewRequestMachine.transition({ from: request.status, command: "supersede", actor: SYSTEM_ACTOR });
    const closed = await tx.updateVersioned(reviewRequests, {
      id: request.id,
      expectedRowVersion: request.rowVersion,
      set: { status: requestMove.to, closedAt: new Date(), updatedAt: new Date() },
    });
    await writeReviewAudit(tx, source, {
      action: "review_request.superseded",
      targetType: "review_request",
      targetId: request.id,
      metadata: {
        versionId: version.id,
        supersededBy: byVersionId,
        request: { from: request.status, to: requestMove.to },
        version: { from: version.reviewStatus, to: move.to },
      },
    });
    await appendEvent(tx, {
      type: "review.superseded",
      aggregate: { id: closed.id, seq: closed.eventSeq },
      actor: eventActorOf(source),
      payload: { ...subject.ref(request, chain), byVersionId },
    });
  }
  return { version: await subject.moveVersion(tx, chain, { reviewStatus: move.to }), requestId: request?.id ?? null };
}
