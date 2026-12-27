/** A deliverable's version under review: the one subject with a task and an earning (D6). */
import { and, deliverables, eq, isNull, versions, type ScopedRepository } from "@repo/db";
import { accrueDeliverableEarning } from "./ledger.js";
import { lockReviewChain, type DeliverableRow, type VideoReviewChain } from "./lock.js";
import type { SubjectAdapter } from "./subject.js";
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

export const videoSubject: SubjectAdapter<VideoReviewChain> = {
  lockChain: lockReviewChain,

  async locate(tx, versionId) {
    const [found] = await tx
      .select({ containerId: deliverables.id, projectId: deliverables.projectId, isArchived: deliverables.isArchived, madeBy: versions.uploadedBy })
      .from(versions)
      .innerJoin(deliverables, eq(deliverables.id, versions.deliverableId))
      .where(and(eq(versions.id, versionId), isNull(versions.deletedAt), isNull(deliverables.deletedAt)))
      .limit(1);
    return found ?? null;
  },

  place: ({ deliverable, version }) => ({
    containerId: deliverable.id,
    projectId: deliverable.projectId,
    isArchived: deliverable.isArchived,
    madeBy: version.uploadedBy,
  }),

  // D2, locked to required for Gate 1.
  openContext: ({ version }) => ({ processingStatus: version.processingStatus, requireInternalReview: true }),

  columns: ({ deliverable, version }) => ({
    projectId: deliverable.projectId,
    deliverableId: deliverable.id,
    versionId: version.id,
  }),

  // `rr_version_consistent` and `rr_deliverable_project_consistent`: the request names these same rows.
  ref: (request, { deliverable, version }) => ({
    requestId: request.id,
    projectId: deliverable.projectId,
    deliverableId: deliverable.id,
    versionId: version.id,
    taskId: deliverable.taskId,
  }),

  moveVersion: (tx, { version }, set) =>
    tx.updateVersioned(versions, {
      id: version.id,
      expectedRowVersion: version.rowVersion,
      set: { ...set, updatedAt: new Date() },
    }),

  async syncMirror(tx, chain) {
    return { ...chain, deliverable: (await syncDeliverableStatus(tx, chain.deliverable.id)) ?? chain.deliverable };
  },

  mirrorChange: (before, after) => ({
    deliverable: { from: before.deliverable.status, to: after.deliverable.status },
  }),

  async afterChange(tx, { deliverable }, source) {
    if (deliverable.taskId) await recomputeTask(tx, deliverable.taskId, source);
  },

  async afterComplete(tx, chain, completion, source) {
    const { taskId } = chain.deliverable;
    if (taskId) {
      const taskSource = { ...source, cause: "request_completed" };
      const others = await countOtherOpenRequests(tx, taskId);
      if (completion.taskEffect === "request_changes" && others === 0 && chain.task?.category === "in_review") {
        await moveTaskAsSystem(tx, taskId, "request_changes", { otherOpenRequests: 0 }, taskSource);
      } else {
        await recomputeTask(tx, taskId, taskSource);
      }
    }
    // D6: the deliverable row is locked (lockReviewChain), so its payee cannot change under us.
    if (completion.outcome !== "approved" || !completion.isFinal) return null;
    return accrueDeliverableEarning(tx, {
      deliverable: chain.deliverable,
      payeeUserId: chain.deliverable.payableEditorId,
      requestId: completion.requestId,
      source,
    });
  },

  task: (tx, { deliverable }) => taskSnapshot(tx, deliverable.taskId),
};
