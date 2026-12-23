/**
 * Archiving and deleting review media. Callers authorize first; each command
 * writes its audit row in the same transaction as the change (Invariant 9).
 */
import { deny } from "@repo/authz";
import { lockTask, recomputeTask, SYSTEM_SOURCE, syncDeliverableStatus } from "@repo/commands";
import { and, auditLogs, deliverables, desc, eq, generateId, isNull, reviewRequests, versions, workspaceMembers, type ScopedRepository } from "@repo/db";
import { REVIEW_OPEN_CODE, REVIEW_OPEN_REASON } from "@repo/shared";
import { ApiHttpError, isForeignKeyViolation, isLedgerForeignKeyViolation, ledgerEntriesExist } from "../lib/errors.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { lockProjectsOf } from "./project-locks.js";
import { lockLinksOf } from "./share-links.js";
import { assertFresh, versioned, type AuditSource } from "./support.js";

/**
 * Review requests and ledger rows are permanent (Invariant 14, `NO ACTION`
 * FKs). `authorize` refuses first; these catch one written in between.
 */
const HISTORY_FOREIGN_KEYS = ["rr_version_consistent", "rr_deliverable_project_consistent"];

function refuseHistoryDelete(error: unknown): never {
  if (isLedgerForeignKeyViolation(error)) throw ledgerEntriesExist("video");
  if (isForeignKeyViolation(error, HISTORY_FOREIGN_KEYS)) throw new AuthzDeniedError(deny("state"));
  throw error;
}

export type Deliverable = typeof deliverables.$inferSelect;
type Version = typeof versions.$inferSelect;

export async function record(
  tx: ScopedRepository,
  audit: AuditSource,
  entry: { action: string; targetType: string; targetId: string; metadata: Record<string, unknown> },
) {
  await tx.insert(auditLogs).values({
    id: generateId(),
    workspaceId: tx.workspaceId,
    actorUserId: audit.actorUserId,
    ipAddress: audit.ipAddress ?? null,
    userAgent: audit.userAgent ?? null,
    ...entry,
  });
}

/**
 * The §6.6 locks on one deliverable: deliverable → open requests → versions →
 * task, each `FOR UPDATE`. Everything a command decides from is what it reads
 * here: the caller's copies may be older than a version that became ready, or an
 * approval, that committed while this waited. Null when the deliverable is gone.
 */
export async function lockDeliverable(tx: ScopedRepository, id: string) {
  const [deliverable] = await tx.select().from(deliverables).where(eq(deliverables.id, id)).limit(1).for("update");
  if (!deliverable || deliverable.deletedAt !== null) return null;
  await tx
    .select({ id: reviewRequests.id })
    .from(reviewRequests)
    .where(and(eq(reviewRequests.deliverableId, id), eq(reviewRequests.status, "open")))
    .orderBy(reviewRequests.id)
    .for("update");
  const versionRows = await tx
    .select()
    .from(versions)
    .where(eq(versions.deliverableId, id))
    .orderBy(versions.id)
    .for("update");
  if (deliverable.taskId) await lockTask(tx, deliverable.taskId);
  return { deliverable, versions: versionRows };
}

/**
 * What reopening a task takes back (§7.2 `delivered_at`). The videos are locked
 * before the task's own row; `reopened` runs once that has moved.
 */
export async function lockDelivered(tx: ScopedRepository, taskId: string) {
  const locked = await tx.select().from(deliverables).where(eq(deliverables.taskId, taskId)).orderBy(deliverables.id).for("update");
  return async function reopened(audit: AuditSource, reason: string | undefined) {
    for (const row of locked) {
      if (row.deliveredAt === null) continue;
      await tx.updateVersioned(deliverables, { id: row.id, expectedRowVersion: row.rowVersion, set: { deliveredAt: null, updatedAt: new Date() } });
      await record(tx, audit, {
        action: "deliverable.reopened",
        targetType: "deliverable",
        targetId: row.id,
        metadata: { taskId, reason: reason ?? null, deliveredAt: row.deliveredAt.toISOString() },
      });
    }
  };
}

/** Archive and unarchive: one command, so both lock, version, recompute and audit alike. */
export async function setDeliverableArchived(
  repo: ScopedRepository,
  input: {
    deliverableId: string;
    archived: boolean;
    expectedRowVersion: number;
    /** The current row as the caller may see it, for `STALE_RESOURCE`. */
    project: (row: Deliverable) => unknown;
    notFound: () => Error;
    audit: AuditSource;
  },
): Promise<Deliverable> {
  const { deliverableId, archived, expectedRowVersion } = input;
  return repo.transaction(async (tx) => {
    await lockProjectsOf(tx, { deliverableIds: [deliverableId] });
    const found = await lockDeliverable(tx, deliverableId);
    if (!found) throw input.notFound();
    // §6.6: a stale copy is told so before its transition is judged.
    assertFresh("deliverable", found.deliverable, expectedRowVersion, input.project);
    if (found.deliverable.isArchived === archived) {
      throw new ApiHttpError(
        409,
        "INVALID_TRANSITION",
        archived ? "This video is already archived." : "This video is not archived.",
      );
    }
    const updated = await versioned("deliverable", input.project, input.notFound, () =>
      tx.updateVersioned(deliverables, {
        id: deliverableId,
        expectedRowVersion,
        set: { isArchived: archived, updatedAt: new Date() },
      }),
    );
    // §4.3: a task counts only the videos that are not archived.
    if (updated.taskId) {
      await recomputeTask(tx, updated.taskId, SYSTEM_SOURCE(archived ? "deliverable_archived" : "deliverable_unarchived"));
    }
    await record(tx, input.audit, {
      action: archived ? "video.asset_archived" : "video.asset_unarchived",
      targetType: "video_asset",
      targetId: updated.id,
      metadata: { projectId: updated.projectId, title: updated.name },
    });
    return updated;
  });
}

export const versionGone = () => new ApiHttpError(404, "VIDEO_NOT_FOUND", "Video version not found.");

/** `isClientVisible` and `clientDownloadEnabled`: what a client sees, and may keep. */
export type VersionSwitch = "isClientVisible" | "clientDownloadEnabled";
const SWITCHED = {
  isClientVisible: "version.client_visibility_changed",
  clientDownloadEnabled: "version.download_access_changed",
} as const;

/**
 * One client-facing switch of a version, on the copy its maker saw; setting it to
 * what it is changes nothing. Hiding also takes the locks of a review command
 * (deliverable → open requests → version) and is refused while a client-stage
 * request is open on it: that request names people who could no longer open it. An
 * internal request does not block it: no client can see one.
 */
export async function setVersionSwitch(
  repo: ScopedRepository,
  input: {
    versionId: string;
    column: VersionSwitch;
    value: boolean;
    expectedRowVersion: number;
    /** The current row as the caller may see it, for `STALE_RESOURCE`. */
    project: (row: Version) => unknown;
    audit: AuditSource;
  },
): Promise<Version> {
  const { versionId, column, value, expectedRowVersion } = input;
  const live = and(eq(versions.id, versionId), isNull(versions.deletedAt));
  return repo.transaction(async (tx) => {
    const requests: { stage: string }[] = [];
    if (column === "isClientVisible" && !value) {
      const [found] = await tx.select({ deliverableId: versions.deliverableId }).from(versions).where(live).limit(1);
      if (!found) throw versionGone();
      const [deliverable] = await tx
        .select({ deletedAt: deliverables.deletedAt })
        .from(deliverables)
        .where(eq(deliverables.id, found.deliverableId))
        .limit(1)
        .for("update");
      if (!deliverable || deliverable.deletedAt !== null) throw versionGone();
      requests.push(
        ...(await tx
          .select({ stage: reviewRequests.stage })
          .from(reviewRequests)
          .where(and(eq(reviewRequests.versionId, versionId), eq(reviewRequests.status, "open")))
          .orderBy(reviewRequests.id)
          .for("update")),
      );
    }
    const [current] = await tx.select().from(versions).where(live).for("update");
    if (!current) throw versionGone();
    assertFresh("version", current, expectedRowVersion, input.project);
    if (requests.some((row) => row.stage === "client")) throw new ApiHttpError(409, REVIEW_OPEN_CODE, REVIEW_OPEN_REASON);
    const before = current[column];
    if (before === value) return current;
    const updated = await versioned("version", input.project, versionGone, () =>
      tx.updateVersioned(versions, { id: versionId, expectedRowVersion, set: { [column]: value, updatedAt: new Date() } }),
    );
    await record(tx, input.audit, { action: SWITCHED[column], targetType: "version", targetId: versionId, metadata: { before, after: value } });
    return updated;
  });
}

/** Returns the versions that went with the deliverable, whose files the caller removes. */
export async function deleteDeliverable(
  repo: ScopedRepository,
  input: { deliverableId: string; notFound: () => Error; audit: AuditSource },
): Promise<Version[]> {
  return repo
    .transaction(async (tx) => {
      await lockLinksOf(tx, { deliverableId: input.deliverableId });
      const found = await lockDeliverable(tx, input.deliverableId);
      if (!found) throw input.notFound();
      const { deliverable } = found;
      // Approved and delivered work is archived, never deleted (§5.6); review and
      // ledger history are held off by their foreign keys.
      if (deliverable.status === "approved" || deliverable.deliveredAt !== null) {
        throw new AuthzDeniedError(deny("state"));
      }
      await tx.delete(deliverables).where(eq(deliverables.id, deliverable.id));
      await record(tx, input.audit, {
        action: "video.asset_deleted",
        targetType: "video_asset",
        targetId: deliverable.id,
        metadata: { projectId: deliverable.projectId, title: deliverable.name },
      });
      return found.versions;
    })
    .catch(refuseHistoryDelete);
}

/**
 * Removing the only version removes its deliverable too; `assertLast` authorizes that.
 * Decides from what it reads under the §6.6 locks.
 */
export async function deleteVersion(
  repo: ScopedRepository,
  input: { version: Version; deliverable: Deliverable; assertLast: () => void; audit: AuditSource },
): Promise<{ assetDeleted: boolean }> {
  const { version, audit } = input;
  return repo
    .transaction(async (tx) => {
      await lockProjectsOf(tx, { deliverableIds: [input.deliverable.id] });
      await lockLinksOf(tx, { deliverableId: input.deliverable.id });
      const found = await lockDeliverable(tx, input.deliverable.id);
      if (!found || !found.versions.some((row) => row.id === version.id)) throw versionGone();
      const { deliverable } = found;
      const assetDeleted = found.versions.length <= 1;

      if (assetDeleted) {
        input.assertLast();
        await tx.delete(deliverables).where(eq(deliverables.id, deliverable.id));
      } else {
        // `current_version_id` must not point at a version that is gone: the newest
        // remaining ready one takes over, and the deliverable and task follow it.
        await tx.delete(versions).where(eq(versions.id, version.id));
        if (deliverable.currentVersionId === version.id) {
          const [next] = await tx
            .select({ id: versions.id })
            .from(versions)
            .where(and(eq(versions.deliverableId, deliverable.id), eq(versions.processingStatus, "ready")))
            .orderBy(desc(versions.versionNumber))
            .limit(1);
          await tx
            .update(deliverables)
            .set({ currentVersionId: next?.id ?? null, ...(next ? {} : { status: "draft" as const }), updatedAt: new Date() })
            .where(eq(deliverables.id, deliverable.id));
          if (next) await syncDeliverableStatus(tx, deliverable.id);
          if (deliverable.taskId) await recomputeTask(tx, deliverable.taskId, SYSTEM_SOURCE("version_deleted"));
        }
      }

      await record(tx, audit, {
        action: "video.version_deleted",
        targetType: "video_version",
        targetId: version.id,
        metadata: { projectId: deliverable.projectId, assetId: deliverable.id, assetDeleted },
      });
      return { assetDeleted };
    })
    .catch(refuseHistoryDelete);
}

/**
 * D6 payee, once, when the first version is committed: the task's assignee when the task has one,
 * else the uploader; in both cases only a user who is an editor. Anyone else
 * leaves it null (a PM or owner sets it before final approval).
 */
export async function payableEditorFor(
  tx: ScopedRepository,
  input: { readonly assigneeId: string | null; readonly uploaderId: string },
): Promise<string | null> {
  const candidate = input.assigneeId ?? input.uploaderId;
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, candidate))
    .limit(1);
  return member?.role === "editor" ? candidate : null;
}
