/**
 * Version ready (D7, §6.1): one transaction sets `current_version_id`,
 * supersedes the previous versions' open requests, mirrors the deliverable's
 * status and recomputes the task. Called by the worker after a transcode and
 * by the API for files with nothing to encode. If a transcode fails nothing
 * here runs, so the previous review continues.
 */
import {
  and,
  deliverables,
  eq,
  isNull,
  reviewRequests,
  versions,
  type ScopedRepository,
} from "@repo/db";
import { reviewRequestMachine, SYSTEM_ACTOR, versionProcessingMachine, versionReviewMachine } from "@repo/domain";
import { SYSTEM_SOURCE, writeReviewAudit, type ReviewAuditSource } from "./audit.js";
import { reviewRef } from "./complete.js";
import { appendEvent, eventActorOf } from "./events.js";
import { ReviewNotFoundError } from "./errors.js";
import { lockTask, type VersionRow } from "./lock.js";
import { recomputeTask } from "./task.js";

export type VersionReadySet = Partial<typeof versions.$inferInsert>;
export type VersionReadyResult = "ready" | "skipped";

export async function markVersionReadyIn(
  tx: ScopedRepository,
  input: { readonly versionId: string; readonly set?: VersionReadySet },
): Promise<VersionReadyResult> {
  const [found] = await tx
    .select({ deliverableId: versions.deliverableId })
    .from(versions)
    .where(eq(versions.id, input.versionId))
    .limit(1);
  if (!found) throw new ReviewNotFoundError("version");

  // deliverable → requests → versions → task, as everywhere else.
  const [deliverable] = await tx
    .select()
    .from(deliverables)
    .where(eq(deliverables.id, found.deliverableId))
    .limit(1)
    .for("update");
  // Re-validate under the lock: a deliverable deleted since the unlocked read has nothing to ready.
  if (!deliverable) throw new ReviewNotFoundError("deliverable");
  if (deliverable.deletedAt !== null) return "skipped";
  const openRequests = await tx
    .select()
    .from(reviewRequests)
    .where(and(eq(reviewRequests.deliverableId, deliverable.id), eq(reviewRequests.status, "open")))
    .orderBy(reviewRequests.id)
    .for("update");
  const all = await tx
    .select()
    .from(versions)
    .where(and(eq(versions.deliverableId, deliverable.id), isNull(versions.deletedAt)))
    .orderBy(versions.id)
    .for("update");
  if (deliverable.taskId) await lockTask(tx, deliverable.taskId);

  const version = all.find((row) => row.id === input.versionId);
  if (!version) return "skipped"; // deleted while transcoding: it never becomes current
  if (!versionProcessingMachine.allowedCommands(version.processingStatus, SYSTEM_ACTOR).includes("mark_ready")) {
    return "skipped"; // a retried job, or the version was trashed while transcoding
  }

  const source = SYSTEM_SOURCE("version_ready");
  const readied = await tx.updateVersioned(versions, {
    id: version.id,
    expectedRowVersion: version.rowVersion,
    set: { ...input.set, processingStatus: "ready", updatedAt: new Date() },
  });

  const others = all.filter((row) => row.id !== version.id && row.processingStatus === "ready");
  const newerExists = others.some((row) => row.versionNumber > version.versionNumber);

  const supersededRequestIds: string[] = [];
  const supersede = async (row: VersionRow): Promise<VersionRow> => {
    if (!versionReviewMachine.allowedCommands(row.reviewStatus, SYSTEM_ACTOR).includes("supersede")) return row;
    const move = versionReviewMachine.transition({ from: row.reviewStatus, command: "supersede", actor: SYSTEM_ACTOR });
    const request = openRequests.find((candidate) => candidate.versionId === row.id);
    if (request) {
      const requestMove = reviewRequestMachine.transition({
        from: request.status,
        command: "supersede",
        actor: SYSTEM_ACTOR,
      });
      const closed = await tx.updateVersioned(reviewRequests, {
        id: request.id,
        expectedRowVersion: request.rowVersion,
        set: { status: requestMove.to, closedAt: new Date(), updatedAt: new Date() },
      });
      supersededRequestIds.push(request.id);
      await writeReviewAudit(tx, source, {
        action: "review_request.superseded",
        targetType: "review_request",
        targetId: request.id,
        metadata: {
          versionId: row.id,
          supersededBy: version.id,
          request: { from: request.status, to: requestMove.to },
          version: { from: row.reviewStatus, to: move.to },
        },
      });
      await appendEvent(tx, {
        type: "review.superseded",
        aggregate: { id: closed.id, seq: closed.eventSeq },
        actor: eventActorOf(source),
        payload: { ...reviewRef(request, deliverable.taskId), byVersionId: version.id },
      });
    }
    return tx.updateVersioned(versions, {
      id: row.id,
      expectedRowVersion: row.rowVersion,
      set: { reviewStatus: move.to, updatedAt: new Date() },
    });
  };

  // Older ready versions are superseded by this one; this one by a newer ready version.
  for (const row of others.filter((candidate) => candidate.versionNumber < version.versionNumber)) {
    await supersede(row);
  }
  const current = newerExists ? await supersede(readied) : readied;

  // The current version is the newest ready one.
  const currentId = newerExists
    ? (deliverable.currentVersionId ?? others.reduce((a, b) => (a.versionNumber > b.versionNumber ? a : b)).id)
    : version.id;
  const currentStatus =
    currentId === version.id ? current.reviewStatus : (others.find((row) => row.id === currentId)?.reviewStatus ?? deliverable.status);
  if (deliverable.currentVersionId !== currentId || deliverable.status !== currentStatus) {
    await tx.updateVersioned(deliverables, {
      id: deliverable.id,
      expectedRowVersion: deliverable.rowVersion,
      set: { currentVersionId: currentId, status: currentStatus, updatedAt: new Date() },
    });
  }

  if (deliverable.taskId) await recomputeTask(tx, deliverable.taskId, source);
  await writeReviewAudit(tx, source, {
    action: "version.ready",
    targetType: "version",
    targetId: version.id,
    metadata: {
      deliverableId: deliverable.id,
      processingStatus: { from: version.processingStatus, to: "ready" },
      currentVersionId: { from: deliverable.currentVersionId, to: currentId },
      supersededRequestIds,
    },
  });
  await appendEvent(tx, {
    type: "version.ready",
    aggregate: { id: current.id, seq: current.eventSeq },
    actor: eventActorOf(source),
    payload: {
      versionId: version.id,
      deliverableId: deliverable.id,
      projectId: deliverable.projectId,
      taskId: deliverable.taskId,
      versionNumber: version.versionNumber,
      uploadedBy: version.uploadedBy,
      supersededRequestIds,
    },
  });
  return "ready";
}

/** `markVersionReadyIn` in its own transaction (the worker). */
export function markVersionReady(
  repo: ScopedRepository,
  input: { readonly versionId: string; readonly set?: VersionReadySet },
): Promise<VersionReadyResult> {
  return repo.transaction((tx) => markVersionReadyIn(tx, input));
}

export type { ReviewAuditSource };
