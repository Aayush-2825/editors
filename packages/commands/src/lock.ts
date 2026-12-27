/**
 * Lock order for every review command (ARCHITECTURE §6.6): deliverable → review request → version
 * → task, each `SELECT … FOR UPDATE`. One order means decide, cancel,
 * supersede and seat reconciliation on the same deliverable queue up instead
 * of deadlocking, and the task lock comes before sibling deliverables are read.
 * Commands that give out seats take the seat users' member, grant and user rows and
 * the project first (`lockSeatContext` in the API); see §6.6.
 */
import {
  and,
  deliverables,
  eq,
  projects,
  reviewRequests,
  tasks,
  versions,
  workflowStatuses,
  type ScopedRepository,
} from "@repo/db";
import type { TaskCategory } from "@repo/domain";
import { ReviewNotFoundError } from "./errors.js";

export type DeliverableRow = typeof deliverables.$inferSelect;
export type RequestRow = typeof reviewRequests.$inferSelect;
export type VersionRow = typeof versions.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;

/** A video version under review: the rows its commands hold. */
export interface VideoReviewChain {
  readonly kind: "version";
  readonly deliverable: DeliverableRow;
  /** The locked request: the one asked for, else the version's open request. */
  readonly request: RequestRow | null;
  readonly version: VersionRow;
  readonly task: (TaskRow & { category: TaskCategory }) | null;
}

export async function lockTask(tx: ScopedRepository, taskId: string) {
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1).for("update");
  if (!task) return null;
  const [status] = await tx
    .select({ category: workflowStatuses.systemCategory })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.id, task.statusId))
    .limit(1);
  return status ? { ...task, category: status.category as TaskCategory } : null;
}

export type ChainKey = { readonly versionId: string } | { readonly requestId: string };

/** The chain of a video. `lockSubject` is the one for a request about anything. */
export async function lockReviewChain(tx: ScopedRepository, key: ChainKey): Promise<VideoReviewChain> {
  let versionId: string;
  let deliverableId: string;
  if ("requestId" in key) {
    const [found] = await tx
      .select({ versionId: reviewRequests.versionId, deliverableId: reviewRequests.deliverableId })
      .from(reviewRequests)
      .where(eq(reviewRequests.id, key.requestId))
      .limit(1);
    // This is the video's chain: a request about a script is not found here.
    if (!found || found.versionId === null || found.deliverableId === null) throw new ReviewNotFoundError("review_request");
    ({ versionId, deliverableId } = found as { versionId: string; deliverableId: string });
  } else {
    const [found] = await tx
      .select({ deliverableId: versions.deliverableId })
      .from(versions)
      .where(eq(versions.id, key.versionId))
      .limit(1);
    if (!found) throw new ReviewNotFoundError("version");
    versionId = key.versionId;
    deliverableId = found.deliverableId;
  }

  const [deliverable] = await tx
    .select()
    .from(deliverables)
    .where(eq(deliverables.id, deliverableId))
    .limit(1)
    .for("update");
  // Re-validate under the lock: what the unlocked read found may have been deleted since.
  if (!deliverable || deliverable.deletedAt !== null) throw new ReviewNotFoundError("deliverable");
  // A project delete holds its deliverables too, so this read is current.
  const [project] = await tx.select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, deliverable.projectId)).limit(1);
  if (project?.deletedAt !== null) throw new ReviewNotFoundError("deliverable");

  const [request] = await tx
    .select()
    .from(reviewRequests)
    .where("requestId" in key ? eq(reviewRequests.id, key.requestId) : and(eq(reviewRequests.versionId, versionId), eq(reviewRequests.status, "open")))
    .limit(1)
    .for("update");

  const [version] = await tx.select().from(versions).where(eq(versions.id, versionId)).limit(1).for("update");
  if (!version || version.deletedAt !== null) throw new ReviewNotFoundError("version");

  const task = deliverable.taskId ? await lockTask(tx, deliverable.taskId) : null;
  return { kind: "version", deliverable, request: request ?? null, version, task };
}
