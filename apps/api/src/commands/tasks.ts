import { appendEvent, eventActorOf } from "@repo/commands";
import {
  auditLogs,
  eq,
  generateId,
  tasks as tasksTable,
  workflowStatuses,
  type ScopedRepository,
} from "@repo/db";
import {
  assertSameCategoryMove,
  chooseStatusRow,
  taskMachine,
  type Actor,
  type TaskCategory,
  type TaskCommand,
} from "@repo/domain";
import type { WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { orderKeyAtIndex } from "../lib/order-keys.js";
import { lockDelivered } from "./deliverables.js";
import { assertFresh, assertWritableFor, versioned, type AuditSource } from "./support.js";

export type TaskRow = typeof tasksTable.$inferSelect;

/** Tells the outbox that a new task is someone's; the consumer leaves out whoever took it themself. */
export async function announceAssignee(tx: ScopedRepository, task: TaskRow, source: AuditSource): Promise<void> {
  if (task.assigneeId === null) return;
  await appendEvent(tx, {
    type: "task.assigned",
    aggregate: { id: task.id, seq: task.eventSeq },
    actor: eventActorOf(source),
    payload: { taskId: task.id, projectId: task.projectId, assigneeId: task.assigneeId },
  });
}

/** Plain field edits a PATCH may carry alongside a status change. */
export type TaskEdits = Partial<
  Pick<typeof tasksTable.$inferInsert, "title" | "description" | "assigneeId" | "priority" | "dueAt">
>;

export interface TransitionTaskInput {
  readonly taskId: string;
  readonly toStatusId: string;
  readonly expectedRowVersion: number;
  /** 0-based index in the target column; unchanged when omitted. */
  readonly position?: number;
  /** Required by `reopen`; audited. */
  readonly reason?: string;
  /** Applied in the same update (PATCH). */
  readonly edits?: TaskEdits;
  readonly actor: Actor;
  readonly workspaceStatus: WorkspaceStatus;
  /** Open review requests on the task's deliverables (system `request_changes`). */
  readonly otherOpenRequests?: number;
  readonly audit: AuditSource & { readonly action?: string; readonly metadata?: Record<string, unknown> };
}

export interface TransitionTaskResult {
  readonly task: TaskRow;
  /** The machine command applied; null for a reorder or a same-category move. */
  readonly command: TaskCommand | null;
  /** False for a position-only reorder (no version check, no bump). */
  readonly changed: boolean;
}

const taskNotFound = () => new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
const project = (row: TaskRow) => row;

/**
 * `tasks.transition` (§4.3, F9): moves a task to a workflow status.
 * - Same status: a position-only reorder; not versioned (§6.6).
 * - Same category, another status row: a versioned status change; in a
 *   manager-only category it needs a PM or owner (`assertSameCategoryMove`).
 * - Another category: the task machine decides (`transitionTo`); a person
 *   asking for a system move gets `SYSTEM_TRANSITION`.
 * - Reopening a delivered task takes back the delivery of its videos, which are
 *   locked first (MASTER §5).
 * Audited in the same transaction. Never writes ledger entries (D6).
 */
export async function transition(
  repo: ScopedRepository,
  input: TransitionTaskInput,
): Promise<TransitionTaskResult> {
  // No task command is on the §5.7 allowlist.
  assertWritableFor(null, null, input.workspaceStatus);

  return repo.transaction(async (tx) => {
    const [existing] = await tx
      .select({ task: tasksTable, category: workflowStatuses.systemCategory })
      .from(tasksTable)
      .innerJoin(workflowStatuses, eq(tasksTable.statusId, workflowStatuses.id))
      .where(eq(tasksTable.id, input.taskId))
      .limit(1);
    if (!existing) throw taskNotFound();

    const [target] = await tx
      .select()
      .from(workflowStatuses)
      .where(eq(workflowStatuses.id, input.toStatusId))
      .limit(1);
    if (!target) {
      throw new ApiHttpError(404, "STATUS_NOT_FOUND", "Workflow status not found in this workspace.");
    }

    const { task } = existing;
    const edits = input.edits ?? {};
    const position =
      input.position === undefined
        ? undefined
        : await orderKeyAtIndex(tx, {
            statusId: target.id,
            taskId: task.id,
            index: input.position,
            current: target.id === task.statusId ? task.position : undefined,
          });
    if (target.id === task.statusId) {
      const positionChanged = position !== undefined && position !== task.position;
      if (!positionChanged && Object.keys(edits).length === 0) {
        return { task, command: null, changed: false };
      }
      const [reordered] = await tx
        .update(tasksTable)
        .set({
          ...edits,
          ...(positionChanged ? { position } : {}),
          updatedAt: new Date(),
        })
        .where(eq(tasksTable.id, task.id))
        .returning();
      return { task: reordered!, command: null, changed: false };
    }

    assertFresh("task", task, input.expectedRowVersion, project);

    const from = existing.category as TaskCategory;
    const to = target.systemCategory as TaskCategory;
    let command: TaskCommand | null = null;
    if (from === to) {
      assertSameCategoryMove(from, input.actor);
    } else {
      command = taskMachine.transitionTo({
        from,
        to,
        actor: input.actor,
        context: { otherOpenRequests: input.otherOpenRequests ?? 0, reason: input.reason },
      }).command;
    }

    const reopened = command === "reopen" ? await lockDelivered(tx, task.id) : null;

    const updated = await versioned("task", project, taskNotFound, () =>
      tx.updateVersioned(tasksTable, {
        id: task.id,
        expectedRowVersion: input.expectedRowVersion,
        set: {
          ...edits,
          statusId: target.id,
          ...(position !== undefined ? { position } : {}),
          updatedAt: new Date(),
        },
      }),
    );

    await tx.insert(auditLogs).values({
      id: generateId(),
      actorUserId: input.audit.actorUserId,
      action: input.audit.action ?? "task.moved",
      targetType: "task",
      targetId: task.id,
      ipAddress: input.audit.ipAddress ?? null,
      userAgent: input.audit.userAgent ?? null,
      metadata: {
        fromStatusId: task.statusId,
        toStatusId: target.id,
        fromCategory: from,
        toCategory: to,
        command,
        rowVersion: updated.rowVersion,
        ...(input.reason ? { reason: input.reason } : {}),
        ...input.audit.metadata,
      },
    });

    await reopened?.(input.audit, input.reason);

    return { task: updated, command, changed: true };
  });
}

/**
 * The status row a system move to `category` lands on (§4.3): the current row
 * when the task is already in that category, else the category's first row.
 */
export async function statusForCategory(
  repo: ScopedRepository,
  current: { statusId: string; category: TaskCategory },
  category: TaskCategory,
): Promise<string | null> {
  const statuses = await repo
    .select({
      id: workflowStatuses.id,
      category: workflowStatuses.systemCategory,
      position: workflowStatuses.position,
    })
    .from(workflowStatuses)
    .where(eq(workflowStatuses.systemCategory, category));
  return chooseStatusRow(
    current,
    category,
    statuses.map((row) => ({ ...row, category: row.category as TaskCategory })),
  );
}

export const tasks = { transition };
