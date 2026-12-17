import {
  and,
  deliverables,
  eq,
  inArray,
  isNull,
  reviewRequests,
  tasks,
  versions,
  workflowStatuses,
  type ScopedRepository,
} from "@repo/db";
import {
  chooseStatusRow,
  recomputeTaskStatus,
  SYSTEM_ACTOR,
  taskMachine,
  type TaskCategory,
  type TaskCommand,
  type TaskContext,
} from "@repo/domain";
import { writeReviewAudit, type ReviewAuditSource } from "./audit.js";
import { accrueTaskEarning } from "./ledger.js";
import { lockTask } from "./lock.js";

/** Open requests on the task's deliverables, not counting `exceptRequestId`. */
export async function countOtherOpenRequests(
  tx: ScopedRepository,
  taskId: string,
  exceptRequestId?: string,
): Promise<number> {
  const rows = await tx
    .select({ id: reviewRequests.id })
    .from(reviewRequests)
    .innerJoin(deliverables, eq(deliverables.id, reviewRequests.deliverableId))
    .where(and(eq(deliverables.taskId, taskId), eq(reviewRequests.status, "open")));
  return rows.filter((row) => row.id !== exceptRequestId).length;
}

/** The status row of `category` a system move lands on (§4.3), or null if the workflow has none. */
async function statusFor(
  tx: ScopedRepository,
  current: { statusId: string; category: TaskCategory },
  target: TaskCategory,
) {
  const statuses = await tx
    .select({
      id: workflowStatuses.id,
      category: workflowStatuses.systemCategory,
      position: workflowStatuses.position,
    })
    .from(workflowStatuses);
  return chooseStatusRow(
    current,
    target,
    statuses.map((row) => ({ ...row, category: row.category as TaskCategory })),
  );
}

/** One system move of a task, versioned and audited. Returns false when nothing could move. */
export async function moveTaskAsSystem(
  tx: ScopedRepository,
  taskId: string,
  command: TaskCommand,
  context: TaskContext | undefined,
  source: ReviewAuditSource,
): Promise<boolean> {
  const task = await lockTask(tx, taskId);
  if (!task) return false;
  const result = taskMachine.transition({ from: task.category, command, actor: SYSTEM_ACTOR, context });
  const statusId = await statusFor(tx, { statusId: task.statusId, category: task.category }, result.to);
  if (!statusId) return false;
  const updated = await tx.updateVersioned(tasks, {
    id: task.id,
    expectedRowVersion: task.rowVersion,
    set: { statusId, updatedAt: new Date() },
  });
  await writeReviewAudit(tx, source, {
    action: "task.moved",
    targetType: "task",
    targetId: task.id,
    metadata: {
      command,
      fromStatusId: task.statusId,
      toStatusId: statusId,
      fromCategory: task.category,
      toCategory: result.to,
      rowVersion: updated.rowVersion,
    },
  });
  // D6 `per_task`: a system move into approved pays the assignee once per (task, editor).
  if (result.to === "approved") {
    await accrueTaskEarning(tx, {
      task: { id: task.id, projectId: task.projectId, assigneeId: task.assigneeId, title: task.title },
      source,
    });
  }
  return true;
}

/** §4.3 `recomputeTaskStatus`, in the caller's transaction. */
export async function recomputeTask(
  tx: ScopedRepository,
  taskId: string,
  source: ReviewAuditSource,
): Promise<void> {
  const task = await lockTask(tx, taskId);
  if (!task) return;
  const rows = await tx
    .select({ id: deliverables.id, currentVersionId: deliverables.currentVersionId })
    .from(deliverables)
    .where(and(eq(deliverables.taskId, taskId), isNull(deliverables.deletedAt), eq(deliverables.isArchived, false)));
  if (rows.length === 0) return;

  const ids = rows.map((row) => row.id);
  const open = await tx
    .select({ deliverableId: reviewRequests.deliverableId })
    .from(reviewRequests)
    .where(and(inArray(reviewRequests.deliverableId, ids), eq(reviewRequests.status, "open")));
  const openIds = new Set(open.map((row) => row.deliverableId));

  const currentIds = rows.flatMap((row) => row.currentVersionId ?? []);
  const current =
    currentIds.length > 0
      ? await tx
          .select({ id: versions.id, reviewStatus: versions.reviewStatus })
          .from(versions)
          .where(inArray(versions.id, currentIds))
      : [];
  const statusOf = new Map(current.map((row) => [row.id, row.reviewStatus]));

  const move = recomputeTaskStatus({
    category: task.category,
    deliverables: rows.map((row) => ({
      hasOpenRequest: openIds.has(row.id),
      currentVersionReviewStatus: row.currentVersionId ? (statusOf.get(row.currentVersionId) ?? null) : null,
    })),
  });
  if (move) await moveTaskAsSystem(tx, taskId, move.command, undefined, source);
}

/** `{ id, category, rowVersion }` of a task, for command responses. */
export async function taskSnapshot(tx: ScopedRepository, taskId: string | null) {
  if (!taskId) return null;
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
  if (!task) return null;
  const [status] = await tx
    .select({ category: workflowStatuses.systemCategory })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.id, task.statusId))
    .limit(1);
  return { id: task.id, category: (status?.category ?? "backlog") as TaskCategory, rowVersion: task.rowVersion };
}

