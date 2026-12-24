import { appendEvent, eventActorOf, lockTask } from "@repo/commands";
import {
  and,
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
import { orderKeyAtIndex, orderKeyBetween, type Neighbours } from "../lib/order-keys.js";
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
  /** Left out, the card stays in the status it is in. */
  readonly toStatusId?: string;
  readonly expectedRowVersion: number;
  /** 0-based index in the target column (`move`, PATCH). */
  readonly position?: number;
  /** The cards to land between (`transition`). */
  readonly between?: Neighbours;
  /** Which cards the caller may name in `between`. */
  readonly visible?: ReturnType<typeof and>;
  /** Required by `reopen`; audited. */
  readonly reason?: string;
  /** Applied in the same update (PATCH). */
  readonly edits?: TaskEdits;
  /** Throws if the caller may not make this change to the row as it is now. */
  readonly guard?: (task: TaskRow) => void;
  /** Who the caller is to the row as it is now: its assignee may have changed. */
  readonly actor: (task: TaskRow) => Actor;
  readonly workspaceStatus: WorkspaceStatus;
  /** Open review requests on the task's deliverables (system `request_changes`). */
  readonly otherOpenRequests?: number;
  readonly audit: AuditSource & { readonly action?: string; readonly metadata?: Record<string, unknown> };
  /** Audit a change that keeps the status too (PATCH). */
  readonly auditSameStatus?: boolean;
}

export interface TransitionTaskResult {
  readonly task: TaskRow;
  /** The machine command applied; null for a reorder or a same-category move. */
  readonly command: TaskCommand | null;
  /** False when the status stayed (no version check, no bump). */
  readonly changed: boolean;
}

const taskNotFound = () => new ApiHttpError(404, "TASK_NOT_FOUND", "Task not found.");
const neighbourMoved = () =>
  new ApiHttpError(409, "NEIGHBOUR_MOVED", "Someone else moved a card here. Showing the latest order.");
const project = (row: TaskRow) => row;

/** The status of a task and the one it is headed for, read without a lock. */
async function reopening(tx: ScopedRepository, taskId: string, toStatusId: string): Promise<boolean> {
  const categories = await tx
    .select({ id: workflowStatuses.id, category: workflowStatuses.systemCategory })
    .from(workflowStatuses);
  const [task] = await tx.select({ statusId: tasksTable.statusId }).from(tasksTable).where(eq(tasksTable.id, taskId)).limit(1);
  const of = (id: string | undefined) => categories.find((status) => status.id === id)?.category;
  return of(task?.statusId) === "delivered" && of(toStatusId) !== "delivered";
}

async function keyFor(tx: ScopedRepository, input: TransitionTaskInput, task: TaskRow, statusId: string) {
  const stays = statusId === task.statusId;
  if (input.between) {
    const key = await orderKeyBetween(tx, { ...input.between, statusId, taskId: task.id, visible: input.visible });
    if (key === null) throw neighbourMoved();
    return key;
  }
  if (input.position === undefined) return undefined;
  return orderKeyAtIndex(tx, { statusId, taskId: task.id, index: input.position, current: stays ? task.position : undefined });
}

/**
 * `tasks.transition` (§4.3, F9): moves a task to a workflow status. The task is
 * locked and judged as it is under that lock (HUB-PLAN §4).
 * - Same status: its fields and place only; not versioned (§6.6).
 * - Same category, another status row: a versioned status change; in a
 *   manager-only category it needs a PM or owner (`assertSameCategoryMove`).
 * - Another category: the task machine decides (`transitionTo`); a person
 *   asking for a system move gets `SYSTEM_TRANSITION`.
 * - Reopening a delivered task takes back the delivery of its videos, which are
 *   locked before the task (MASTER §5).
 * Audited in the same transaction. Never writes ledger entries (D6).
 */
export async function transition(
  repo: ScopedRepository,
  input: TransitionTaskInput,
): Promise<TransitionTaskResult> {
  // No task command is on the §5.7 allowlist.
  assertWritableFor(null, null, input.workspaceStatus);

  return repo.transaction(async (tx) => {
    const reopened =
      input.toStatusId && (await reopening(tx, input.taskId, input.toStatusId))
        ? await lockDelivered(tx, input.taskId)
        : null;
    const locked = await lockTask(tx, input.taskId);
    if (!locked) throw taskNotFound();
    const { category, ...task } = locked;
    input.guard?.(task);

    const toStatusId = input.toStatusId ?? task.statusId;
    const [target] = await tx.select().from(workflowStatuses).where(eq(workflowStatuses.id, toStatusId)).limit(1);
    if (!target) {
      throw new ApiHttpError(404, "STATUS_NOT_FOUND", "Workflow status not found in this workspace.");
    }

    const edits = input.edits ?? {};
    const edited = Object.keys(edits).length > 0;

    if (target.id === task.statusId) {
      const position = await keyFor(tx, input, task, target.id);
      const placed = position !== undefined && position !== task.position;
      let after: TaskRow = task;
      if (placed || edited) {
        [after] = (await tx
          .update(tasksTable)
          // A new place in the lane is not a change to the task: its lists keep their order.
          .set({ ...edits, ...(placed ? { position } : {}), ...(edited ? { updatedAt: new Date() } : {}) })
          .where(eq(tasksTable.id, task.id))
          .returning()) as [TaskRow];
      }
      if (input.auditSameStatus) {
        await record(tx, input, task.id, { statusId: task.statusId });
      }
      return { task: after, command: null, changed: false };
    }

    assertFresh("task", task, input.expectedRowVersion, project);

    const from: TaskCategory = category;
    const to = target.systemCategory as TaskCategory;
    const actor = input.actor(task);
    let command: TaskCommand | null = null;
    if (from === to) {
      assertSameCategoryMove(from, actor);
    } else {
      command = taskMachine.transitionTo({
        from,
        to,
        actor,
        context: { otherOpenRequests: input.otherOpenRequests ?? 0, reason: input.reason },
      }).command;
    }
    // Delivered only after the videos were passed over unlocked: theirs would be out of order now.
    if (command === "reopen" && !reopened) {
      throw new ApiHttpError(409, "STALE_RESOURCE", "This task changed. The board has been refreshed.");
    }

    const position = await keyFor(tx, input, task, target.id);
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

    await record(tx, input, task.id, {
      fromStatusId: task.statusId,
      toStatusId: target.id,
      fromCategory: from,
      toCategory: to,
      command,
      rowVersion: updated.rowVersion,
      ...(input.reason ? { reason: input.reason } : {}),
      ...input.audit.metadata,
    });

    await reopened?.(input.audit, input.reason);

    return { task: updated, command, changed: true };
  });
}

async function record(tx: ScopedRepository, input: TransitionTaskInput, taskId: string, metadata: Record<string, unknown>) {
  await tx.insert(auditLogs).values({
    id: generateId(),
    actorUserId: input.audit.actorUserId,
    action: input.audit.action ?? "task.moved",
    targetType: "task",
    targetId: taskId,
    ipAddress: input.audit.ipAddress ?? null,
    userAgent: input.audit.userAgent ?? null,
    metadata,
  });
}

/**
 * A new place in the lane the card is in (HUB-PLAN §5.3): no version, no last
 * change and no audit row. The card is locked; its neighbours are only read, so
 * two drops into one gap may take one key and are then ordered by id.
 */
export async function reorder(
  repo: ScopedRepository,
  input: Neighbours & {
    taskId: string;
    visible: ReturnType<typeof and>;
    workspaceStatus: WorkspaceStatus;
    guard: (task: TaskRow) => void;
  },
): Promise<TaskRow> {
  assertWritableFor(null, null, input.workspaceStatus);

  return repo.transaction(async (tx) => {
    const locked = await lockTask(tx, input.taskId);
    if (!locked) throw taskNotFound();
    const task: TaskRow & { category?: TaskCategory } = locked;
    delete task.category;
    input.guard(task);
    const position = await orderKeyBetween(tx, { ...input, statusId: task.statusId });
    if (position === null) throw neighbourMoved();
    if (position === task.position) return task;
    const [placed] = await tx.update(tasksTable).set({ position }).where(eq(tasksTable.id, task.id)).returning();
    return placed!;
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

export const tasks = { transition, reorder };
