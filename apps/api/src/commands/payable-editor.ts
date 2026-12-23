/**
 * `deliverables.set_payable_editor` (A8, D6): who a deliverable's earning goes
 * to. Callers authorize first.
 *
 * The payee must be an active editor who can see the deliverable (Q1):
 * assigned to its project, or the assignee of its task.
 *
 * Lock order (§6.6): the payee's member row (FOR SHARE, so they cannot be
 * removed or demoted mid-change), then the deliverable; the assignment and
 * the task are read unlocked after that. Once an earning
 * exists the payee is fixed (`409 EARNING_ACCRUED`): ledger rows are permanent.
 * If the deliverable already passed a final approval with no earning (no payee
 * then, or no rate), setting a payee accrues it now, in the same transaction.
 */
import { accrueDeliverableEarning, appendEvent, eventActorOf, writeReviewAudit } from "@repo/commands";
import {
  and,
  deliverables,
  desc,
  editorLedgerEntries,
  eq,
  isNull,
  projectMemberAssignments,
  reviewRequests,
  tasks,
  users,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { EarningOutcome } from "@repo/commands";
import { ApiHttpError } from "../lib/errors.js";
import { lockProjectsOf } from "./project-locks.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

export interface SetPayableEditorInput {
  readonly deliverableId: string;
  readonly userId: string | null;
  readonly expectedRowVersion: number;
  readonly audit: AuditSource;
}

type DeliverableRow = typeof deliverables.$inferSelect;

export const payableEditorWire = (row: DeliverableRow) => ({
  id: row.id,
  payableEditorId: row.payableEditorId,
  rowVersion: row.rowVersion,
});

const notFound = () => new ApiHttpError(404, "ASSET_NOT_FOUND", "Asset not found.");
const notPayable = () =>
  new ApiHttpError(422, "PAYEE_NOT_EDITOR", "Earnings can only go to an editor who works on this video.");

/** Assigned to the deliverable's project, or the assignee of its task. */
async function canSee(tx: ScopedRepository, deliverable: DeliverableRow, userId: string, memberId: string): Promise<boolean> {
  const [assignment] = await tx
    .select({ id: projectMemberAssignments.id })
    .from(projectMemberAssignments)
    .where(and(eq(projectMemberAssignments.memberId, memberId), eq(projectMemberAssignments.projectId, deliverable.projectId)))
    .limit(1);
  if (assignment) return true;
  if (!deliverable.taskId) return false;
  const [task] = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.id, deliverable.taskId), eq(tasks.assigneeId, userId)))
    .limit(1);
  return task !== undefined;
}

export async function setPayableEditor(repo: ScopedRepository, input: SetPayableEditorInput) {
  return repo.transaction(async (tx) => {
    let payeeMemberId: string | null = null;
    if (input.userId !== null) {
      const [member] = await tx
        .select({ id: workspaceMembers.id, role: workspaceMembers.role })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(and(eq(workspaceMembers.userId, input.userId), isNull(users.deletedAt)))
        .limit(1)
        .for("share", { of: workspaceMembers });
      if (member?.role !== "editor") throw notPayable();
      payeeMemberId = member.id;
    }

    await lockProjectsOf(tx, { deliverableIds: [input.deliverableId] });
    // Every review command locks the deliverable before its request, so this serializes with a final approval.
    const [deliverable] = await tx
      .select()
      .from(deliverables)
      .where(eq(deliverables.id, input.deliverableId))
      .limit(1)
      .for("update");
    if (!deliverable || deliverable.deletedAt !== null) throw notFound();
    assertFresh("deliverable", deliverable, input.expectedRowVersion, payableEditorWire);

    const [earned] = await tx
      .select({ id: editorLedgerEntries.id })
      .from(editorLedgerEntries)
      .where(and(eq(editorLedgerEntries.deliverableId, deliverable.id), eq(editorLedgerEntries.entryType, "earning")))
      .limit(1);
    if (earned) {
      throw new ApiHttpError(
        409,
        "EARNING_ACCRUED",
        "This video's earning is already in the payout ledger, so who it is paid to cannot change.",
      );
    }
    if (payeeMemberId !== null && !(await canSee(tx, deliverable, input.userId!, payeeMemberId))) throw notPayable();
    if (deliverable.payableEditorId === input.userId) {
      return { deliverable: payableEditorWire(deliverable), earning: null };
    }

    const updated = await versioned("deliverable", payableEditorWire, notFound, () =>
      tx.updateVersioned(deliverables, {
        id: deliverable.id,
        expectedRowVersion: deliverable.rowVersion,
        set: { payableEditorId: input.userId, updatedAt: new Date() },
      }),
    );

    // A final approval that paid nothing (D6): pay it now that there is a payee.
    let earning: EarningOutcome = null;
    if (input.userId !== null) {
      const [finalApproval] = await tx
        .select({ id: reviewRequests.id })
        .from(reviewRequests)
        .where(
          and(
            eq(reviewRequests.deliverableId, deliverable.id),
            eq(reviewRequests.isFinal, true),
            eq(reviewRequests.status, "approved"),
          ),
        )
        .orderBy(desc(reviewRequests.closedAt))
        .limit(1);
      if (finalApproval) {
        earning = await accrueDeliverableEarning(tx, {
          deliverable: updated,
          payeeUserId: input.userId,
          requestId: finalApproval.id,
          source: input.audit,
        });
      }
    }

    await writeReviewAudit(tx, input.audit, {
      action: "deliverable.payable_editor_changed",
      targetType: "deliverable",
      targetId: deliverable.id,
      metadata: { before: deliverable.payableEditorId, after: input.userId, earning },
    });
    await appendEvent(tx, {
      type: "deliverable.payable_editor_changed",
      aggregate: { id: updated.id, seq: updated.eventSeq },
      actor: eventActorOf(input.audit),
      payload: {
        deliverableId: updated.id,
        projectId: updated.projectId,
        taskId: updated.taskId,
        from: deliverable.payableEditorId,
        to: input.userId,
        earning,
      },
    });
    return { deliverable: payableEditorWire(updated), earning };
  });
}
