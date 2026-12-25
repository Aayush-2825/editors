/**
 * F8: hands a finally approved video over. Its task is delivered with the last of
 * its videos; `tasks.transition` takes both back when the task is reopened.
 *
 * Locks (MASTER §5): project → deliverable → open requests → versions → task.
 */
import type { UserActor } from "@repo/domain";
import { appendEvent, eventActorOf, recomputeTask, SYSTEM_SOURCE, taskSnapshot, lockTask } from "@repo/commands";
import { and, deliverables, eq, isNull, type ScopedRepository } from "@repo/db";
import type { WorkspaceStatus } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import { lockDeliverable, record, type Deliverable } from "./deliverables.js";
import { lockProjectsOf } from "./project-locks.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";
import { statusForCategory, transition } from "./tasks.js";

const refuse = (reason: string) => new ApiHttpError(409, "INVALID_TRANSITION", reason);

export async function deliver(
  repo: ScopedRepository,
  input: {
    deliverableId: string;
    expectedRowVersion: number;
    /** The current row as the caller may see it, for `STALE_RESOURCE`. */
    project: (row: Deliverable) => unknown;
    notFound: () => Error;
    actor: UserActor;
    workspaceStatus: WorkspaceStatus;
    audit: AuditSource;
  },
) {
  const { deliverableId, expectedRowVersion, audit } = input;
  return repo.transaction(async (tx) => {
    // The approval of a task may insert an earning, which names the project.
    await lockProjectsOf(tx, { deliverableIds: [deliverableId] });
    const found = await lockDeliverable(tx, deliverableId);
    if (!found) throw input.notFound();
    const { deliverable } = found;
    assertFresh("deliverable", deliverable, expectedRowVersion, input.project);
    if (deliverable.isArchived) throw refuse("This video is archived.");
    if (deliverable.deliveredAt !== null) throw refuse("This video is already delivered.");
    if (deliverable.status !== "approved") throw refuse("This video is not approved.");
    // Once ready it would replace the approved one under the client.
    const current = found.versions.find((row) => row.id === deliverable.currentVersionId)?.versionNumber ?? 0;
    const onItsWay = found.versions.some(
      (row) => row.versionNumber > current && row.deletedAt === null && (row.processingStatus === "uploading" || row.processingStatus === "processing"),
    );
    if (onItsWay) throw refuse("A newer version of this video is being processed.");

    const now = new Date();
    const delivered = await versioned("deliverable", input.project, input.notFound, () =>
      tx.updateVersioned(deliverables, { id: deliverableId, expectedRowVersion, set: { deliveredAt: now, updatedAt: now } }),
    );
    await record(tx, audit, {
      action: "deliverable.delivered",
      targetType: "deliverable",
      targetId: deliverableId,
      metadata: { projectId: delivered.projectId, versionId: delivered.currentVersionId, before: deliverable.status, after: "delivered" },
    });
    await appendEvent(tx, {
      type: "deliverable.delivered",
      aggregate: { id: deliverableId, seq: delivered.eventSeq },
      actor: eventActorOf(audit),
      payload: { deliverableId, projectId: delivered.projectId },
    });
    if (delivered.taskId) await deliverTask(tx, delivered.taskId, input);
    return { deliverable: delivered, task: await taskSnapshot(tx, delivered.taskId) };
  });
}

/** Moves the locked task on once every video it counts (§4.3) is delivered. */
async function deliverTask(tx: ScopedRepository, taskId: string, input: Parameters<typeof deliver>[1]) {
  // A task reopened with nothing changed is still in progress: its videos say it is approved.
  await recomputeTask(tx, taskId, SYSTEM_SOURCE("deliverable_delivered"));
  const task = await lockTask(tx, taskId);
  if (task?.category !== "approved") return;
  const [waiting] = await tx
    .select({ id: deliverables.id })
    .from(deliverables)
    .where(
      and(eq(deliverables.taskId, taskId), isNull(deliverables.deletedAt), eq(deliverables.isArchived, false), isNull(deliverables.deliveredAt)),
    )
    .limit(1);
  if (waiting) return;
  const toStatusId = await statusForCategory(tx, task, "delivered");
  // A workflow without a delivered column keeps its task where it is.
  if (toStatusId === null) return;
  await transition(tx, {
    taskId,
    toStatusId,
    expectedRowVersion: task.rowVersion,
    actor: () => input.actor,
    workspaceStatus: input.workspaceStatus,
    audit: { ...input.audit, metadata: { cause: "deliverable_delivered", deliverableId: input.deliverableId } },
  });
}
