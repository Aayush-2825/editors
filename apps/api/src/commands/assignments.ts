/**
 * Giving or taking a project assignment (§5.8). One command for the members
 * dialog and for an approved access request.
 */
import {
  and,
  auditLogs,
  eq,
  generateId,
  projectMemberAssignments,
  type ScopedRepository,
  type workspaceMembers,
} from "@repo/db";
import { currentEpoch, type AccessChanges } from "./access-changes.js";
import { reviewSeats } from "./reviews.js";
import type { AuditSource } from "./support.js";

/**
 * `member` is the row the caller has already locked FOR UPDATE (§6.6: the member
 * row before any assignment), and is not a client.
 */
export async function setProjectAssignment(
  tx: ScopedRepository,
  input: {
    member: Pick<typeof workspaceMembers.$inferSelect, "id" | "userId">;
    projectId: string;
    assigned: boolean;
    audit: AuditSource;
    access: AccessChanges;
  },
): Promise<void> {
  const { member, projectId, assigned, audit } = input;
  // Removing takes every row, so none from the folder era is left granting access.
  const theirs = and(
    eq(projectMemberAssignments.workspaceId, tx.workspaceId),
    eq(projectMemberAssignments.projectId, projectId),
    eq(projectMemberAssignments.memberId, member.id),
  );
  if (assigned) {
    const [existing] = await tx.select({ id: projectMemberAssignments.id }).from(projectMemberAssignments).where(theirs).limit(1);
    if (!existing) {
      await tx.insert(projectMemberAssignments).values({
        id: generateId(),
        workspaceId: tx.workspaceId,
        projectId,
        memberId: member.id,
        assignedById: audit.actorUserId,
      });
    }
  } else {
    await tx.delete(projectMemberAssignments).where(theirs);
  }

  await tx.insert(auditLogs).values({
    id: generateId(),
    workspaceId: tx.workspaceId,
    actorUserId: audit.actorUserId,
    action: "project.member_assigned",
    targetType: "project",
    targetId: projectId,
    ipAddress: audit.ipAddress ?? null,
    userAgent: audit.userAgent ?? null,
    metadata: { memberId: member.id, assigned },
  });

  await reviewSeats.reconcile(tx, { userIds: [member.userId], cause: "assignment_removed", audit });

  if (!assigned) {
    await input.access.record(tx, {
      memberId: member.id,
      userId: member.userId,
      change: "assignment_removed",
      projectIds: [projectId],
      epoch: await currentEpoch(tx, member.id),
      actorUserId: audit.actorUserId,
    });
  }
}
