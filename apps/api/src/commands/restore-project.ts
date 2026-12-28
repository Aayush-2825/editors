/**
 * Bringing a deleted project back. Nothing under it was marked, so what was live
 * when it went is live again; what had been deleted before stays deleted.
 */
import {
  and,
  auditLogs,
  clientProjectAccess,
  eq,
  generateId,
  isNotNull,
  projectContainers,
  projectMemberAssignments,
  projects,
  type ScopedRepository,
} from "@repo/db";
import { AuthzDeniedError } from "../middleware/authz.js";
import { lockRoots } from "./containers.js";
import { bumpPermissionEpochs, lockMemberRows } from "./member-locks.js";
import { NOT_DELETED, pastPurge, type AuditSource } from "./support.js";

const projectGone = () => new AuthzDeniedError({ allow: false, status: 404, reason: "not_found" });

export async function restoreProject(repo: ScopedRepository, input: { projectId: string; audit: AuditSource }): Promise<void> {
  const gone = and(eq(projects.id, input.projectId), isNotNull(projects.deletedAt));
  await repo.transaction(async (tx) => {
    const [seen] = await tx.select({ clientId: projects.clientId }).from(projects).where(gone).limit(1);
    if (!seen) throw projectGone();
    await lockRoots(tx, [seen.clientId]);
    const holders = (
      await Promise.all([
        tx.select({ id: clientProjectAccess.memberId }).from(clientProjectAccess).where(eq(clientProjectAccess.projectId, input.projectId)),
        tx.select({ id: projectMemberAssignments.memberId }).from(projectMemberAssignments).where(eq(projectMemberAssignments.projectId, input.projectId)),
      ])
    )
      .flat()
      .map((row) => row.id);
    const members = await lockMemberRows(tx, holders);
    const [row] = await tx.select({ name: projects.name, containerId: projects.containerId, purgeAfter: projects.purgeAfter }).from(projects).where(gone).for("update");
    if (!row || pastPurge(row.purgeAfter)) throw projectGone();
    // Its folder may have been deleted since: it was empty of live projects then.
    let { containerId } = row;
    if (containerId !== null) {
      const [container] = await tx
        .select({ deletedAt: projectContainers.deletedAt })
        .from(projectContainers)
        .where(eq(projectContainers.id, containerId));
      if (!container || container.deletedAt !== null) containerId = null;
    }
    await tx.update(projects).set({ ...NOT_DELETED, containerId }).where(eq(projects.id, input.projectId));
    await bumpPermissionEpochs(tx, members);
    await tx.insert(auditLogs).values({
      ...input.audit,
      id: generateId(),
      action: "project.restored",
      targetType: "project",
      targetId: input.projectId,
      metadata: { name: row.name },
    });
  });
}
