import {
  deliverables,
  eq,
  reviewRequests,
  versions,
  type ScopedRepository,
} from "@repo/db";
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
import { accrueDeliverableEarning } from "./ledger.js";
import type { DeliverableRow, RequestRow, ReviewChain, VersionRow } from "./lock.js";
import { countOtherOpenRequests, moveTaskAsSystem, recomputeTask, taskSnapshot } from "./task.js";

/** The deliverable mirrors its current version's review status (§3, §7.2). */
export async function syncDeliverableStatus(
  tx: ScopedRepository,
  deliverableId: string,
): Promise<DeliverableRow | null> {
  const [deliverable] = await tx.select().from(deliverables).where(eq(deliverables.id, deliverableId)).limit(1);
  if (!deliverable?.currentVersionId) return deliverable ?? null;
  const [current] = await tx
    .select({ reviewStatus: versions.reviewStatus })
    .from(versions)
    .where(eq(versions.id, deliverable.currentVersionId))
    .limit(1);
  if (!current || current.reviewStatus === deliverable.status) return deliverable;
  return tx.updateVersioned(deliverables, {
    id: deliverable.id,
    expectedRowVersion: deliverable.rowVersion,
    set: { status: current.reviewStatus, updatedAt: new Date() },
  });
}

export interface RequestClosure {
  readonly request: RequestRow;
  readonly version: VersionRow;
  readonly deliverable: DeliverableRow;
  readonly task: Awaited<ReturnType<typeof taskSnapshot>>;
  /** What a final approval did to the ledger (D6); null otherwise. */
  readonly earning?: EarningOutcome;
}

/** Why a request completed, for `review.completed`. */
export type CompletionCause = "decision" | "seat_ineligible" | "reviewers_amended";

/** The ids every review event carries. */
export function reviewRef(request: Pick<RequestRow, "id" | "projectId" | "deliverableId" | "versionId">, taskId: string | null) {
  return {
    requestId: request.id,
    projectId: request.projectId,
    deliverableId: request.deliverableId,
    versionId: request.versionId,
    taskId,
  };
}

type OpenChain = ReviewChain & { readonly request: RequestRow };

async function finish(
  tx: ScopedRepository,
  chain: OpenChain,
  request: RequestRow,
  version: VersionRow,
): Promise<RequestClosure> {
  const deliverable = (await syncDeliverableStatus(tx, chain.deliverable.id)) ?? chain.deliverable;
  return { request, version, deliverable, task: await taskSnapshot(tx, chain.deliverable.taskId) };
}

/**
 * A rule outcome closes the request (§4.2): request, version, deliverable
 * mirror and task, the D6 earning when a final request is approved, the audit
 * row and `review.completed`, all in the caller's transaction (§6.1).
 */
export async function completeRequest(
  tx: ScopedRepository,
  chain: OpenChain,
  outcome: "approved" | "changes_requested",
  source: ReviewAuditSource,
  cause: CompletionCause = "decision",
): Promise<RequestClosure> {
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
    context: { processingStatus: version.processingStatus, stage: request.stage, isFinal: request.isFinal },
  });

  const closedRequest = await tx.updateVersioned(reviewRequests, {
    id: request.id,
    expectedRowVersion: request.rowVersion,
    set: { status: requestMove.to, closedAt: new Date(), updatedAt: new Date() },
  });
  const updatedVersion = await tx.updateVersioned(versions, {
    id: version.id,
    expectedRowVersion: version.rowVersion,
    set: { reviewStatus: versionMove.to, updatedAt: new Date() },
  });
  const closure = await finish(tx, chain, closedRequest, updatedVersion);

  const taskId = chain.deliverable.taskId;
  if (taskId) {
    const taskSource = { ...source, cause: "request_completed" };
    const others = await countOtherOpenRequests(tx, taskId);
    if (
      plan.taskEffect === "request_changes" &&
      others === 0 &&
      chain.task?.category === "in_review"
    ) {
      await moveTaskAsSystem(tx, taskId, "request_changes", { otherOpenRequests: 0 }, taskSource);
    } else {
      await recomputeTask(tx, taskId, taskSource);
    }
  }

  // D6: the deliverable row is locked (lockReviewChain), so its payee cannot change under us.
  const earning =
    outcome === "approved" && request.isFinal
      ? await accrueDeliverableEarning(tx, {
          deliverable: chain.deliverable,
          payeeUserId: chain.deliverable.payableEditorId,
          requestId: request.id,
          source,
        })
      : null;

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
      deliverable: { from: chain.deliverable.status, to: closure.deliverable.status },
      cause,
      earning,
    },
  });
  await appendEvent(tx, {
    type: "review.completed",
    aggregate: { id: closedRequest.id, seq: closedRequest.eventSeq },
    actor: eventActorOf(source),
    payload: {
      ...reviewRef(request, taskId),
      outcome,
      stage: request.stage,
      isFinal: request.isFinal,
      cause,
      earning,
    },
  });
  return { ...closure, task: await taskSnapshot(tx, taskId), earning };
}

/**
 * Cancel or expire an open request: the version goes back to the status it had
 * when the request opened (§4.1) and the task is recomputed.
 */
export async function closeRequestUndecided(
  tx: ScopedRepository,
  chain: OpenChain,
  command: "cancel" | "expire",
  actor: Actor,
  source: ReviewAuditSource,
  reason?: string,
): Promise<RequestClosure> {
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
  const updatedVersion = await tx.updateVersioned(versions, {
    id: version.id,
    expectedRowVersion: version.rowVersion,
    set: { reviewStatus: versionMove.to, updatedAt: new Date() },
  });
  const closure = await finish(tx, chain, closedRequest, updatedVersion);
  if (chain.deliverable.taskId) {
    await recomputeTask(tx, chain.deliverable.taskId, { ...source, cause: "request_cancelled" });
  }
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
    payload: { ...reviewRef(request, chain.deliverable.taskId), command, reason: reason ?? null },
  });
  return { ...closure, task: await taskSnapshot(tx, chain.deliverable.taskId) };
}
