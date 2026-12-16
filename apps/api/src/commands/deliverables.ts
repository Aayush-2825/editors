/**
 * Archiving and deleting review media. Callers authorize first; each command
 * writes its audit row in the same transaction as the change (Invariant 9).
 */
import { deny } from "@repo/authz";
import { auditLogs, deliverables, eq, generateId, versions, workspaceMembers, type ScopedRepository } from "@repo/db";
import { isForeignKeyViolation } from "../lib/errors.js";
import { AuthzDeniedError } from "../middleware/authz.js";
import { versioned, type AuditSource } from "./support.js";

/**
 * Review requests and ledger rows are permanent (Invariant 14, `NO ACTION`
 * FKs). `authorize` refuses first; these catch one written in between.
 */
const HISTORY_FOREIGN_KEYS = [
  "editor_ledger_entries_ws_deliverable_fk",
  "editor_ledger_entries_ws_review_request_fk",
  "rr_version_consistent",
  "rr_deliverable_project_consistent",
];

function refuseHistoryDelete(error: unknown): never {
  if (isForeignKeyViolation(error, HISTORY_FOREIGN_KEYS)) throw new AuthzDeniedError(deny("state"));
  throw error;
}

type Deliverable = typeof deliverables.$inferSelect;
type Version = typeof versions.$inferSelect;

async function record(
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

export async function archiveDeliverable(
  repo: ScopedRepository,
  input: {
    deliverableId: string;
    expectedRowVersion: number;
    /** The current row as the caller may see it, for `STALE_RESOURCE`. */
    project: (row: Deliverable) => unknown;
    notFound: () => Error;
    audit: AuditSource;
  },
): Promise<Deliverable> {
  return repo.transaction(async (tx) => {
    const updated = await versioned("deliverable", input.project, input.notFound, () =>
      tx.updateVersioned(deliverables, {
        id: input.deliverableId,
        expectedRowVersion: input.expectedRowVersion,
        set: { isArchived: true, updatedAt: new Date() },
      }),
    );
    await record(tx, input.audit, {
      action: "video.asset_archived",
      targetType: "video_asset",
      targetId: updated.id,
      metadata: { projectId: updated.projectId, title: updated.name },
    });
    return updated;
  });
}

export async function deleteDeliverable(
  repo: ScopedRepository,
  input: { deliverable: Deliverable; audit: AuditSource },
): Promise<void> {
  const { deliverable, audit } = input;
  await repo
    .transaction(async (tx) => {
      await tx.delete(deliverables).where(eq(deliverables.id, deliverable.id));
      await record(tx, audit, {
        action: "video.asset_deleted",
        targetType: "video_asset",
        targetId: deliverable.id,
        metadata: { projectId: deliverable.projectId, title: deliverable.name },
      });
    })
    .catch(refuseHistoryDelete);
}

/** Removing the only version removes its deliverable too; `assertLast` authorizes that. */
export async function deleteVersion(
  repo: ScopedRepository,
  input: { version: Version; deliverable: Deliverable; assertLast: () => void; audit: AuditSource },
): Promise<{ assetDeleted: boolean }> {
  const { version, deliverable, audit } = input;
  return repo
    .transaction(async (tx) => {
      const siblings = await tx
        .select({ id: versions.id })
        .from(versions)
        .where(eq(versions.deliverableId, deliverable.id));
      const assetDeleted = siblings.length <= 1;

      if (assetDeleted) {
        input.assertLast();
        await tx.delete(deliverables).where(eq(deliverables.id, deliverable.id));
      } else {
        // `current_version_id` must not point at a version that is gone.
        if (deliverable.currentVersionId === version.id) {
          await tx
            .update(deliverables)
            .set({ currentVersionId: null, updatedAt: new Date() })
            .where(eq(deliverables.id, deliverable.id));
        }
        await tx.delete(versions).where(eq(versions.id, version.id));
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
 * D6 payee of a new deliverable: the task's assignee when the task has one,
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
