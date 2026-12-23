/**
 * A planned video (FOLDERS-V2-AND-HIERARCHY-PLAN §7.5): a deliverable without a
 * version and the task to make it, in one transaction. Callers authorize first.
 * Nobody is paid for it until its first version is committed (`uploads.ts`).
 *
 * Lock order (§6.6): the assignee's member row (FOR SHARE, so they cannot leave
 * or become a client meanwhile) → the project (FOR SHARE) → the new rows.
 */
import {
  auditLogs,
  deliverables,
  eq,
  generateId,
  projects,
  tasks,
  workspaceMembers,
  type ScopedRepository,
} from "@repo/db";
import type { PlanVideoInput } from "@repo/shared";
import { ApiHttpError } from "../lib/errors.js";
import type { Complete } from "../lib/idempotency.js";
import { orderKeyAtEnd } from "../lib/order-keys.js";
import type { AuditSource } from "./support.js";
import { announceAssignee } from "./tasks.js";

export async function planVideo(
  repo: ScopedRepository,
  input: { projectId: string; statusId: string; video: PlanVideoInput; audit: AuditSource },
  complete: Complete,
): Promise<{ deliverableId: string; taskId: string }> {
  const { projectId, statusId, video, audit } = input;
  const assigneeId = video.assigneeId ?? null;
  return repo.transaction(async (tx) => {
    if (assigneeId !== null) {
      const [member] = await tx
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, assigneeId))
        .limit(1)
        .for("share");
      if (!member) throw new ApiHttpError(404, "ASSIGNEE_NOT_FOUND", "Assignee is not a member of this workspace.");
      if (member.role === "client_reviewer") {
        throw new ApiHttpError(400, "INVALID_ASSIGNEE", "Client reviewers cannot be assigned internal tasks.");
      }
    }
    const [project] = await tx.select({ deletedAt: projects.deletedAt }).from(projects).where(eq(projects.id, projectId)).limit(1).for("share");
    if (!project || project.deletedAt !== null) throw new ApiHttpError(404, "PROJECT_NOT_FOUND", "Project not found.");

    const planned = { deliverableId: generateId(), taskId: generateId() };
    const [task] = await tx.insert(tasks).values({
      id: planned.taskId,
      workspaceId: tx.workspaceId,
      projectId,
      statusId,
      assigneeId,
      createdById: audit.actorUserId,
      title: video.name,
      description: video.description ?? null,
      dueAt: video.dueAt ? new Date(video.dueAt) : null,
      position: await orderKeyAtEnd(tx, statusId),
    }).returning();
    await tx.insert(deliverables).values({
      id: planned.deliverableId,
      workspaceId: tx.workspaceId,
      projectId,
      taskId: planned.taskId,
      name: video.name,
      folderName: video.group ?? null,
      createdById: audit.actorUserId,
    });
    await tx.insert(auditLogs).values({
      id: generateId(),
      workspaceId: tx.workspaceId,
      actorUserId: audit.actorUserId,
      ipAddress: audit.ipAddress ?? null,
      userAgent: audit.userAgent ?? null,
      action: "deliverable.planned",
      targetType: "deliverable",
      targetId: planned.deliverableId,
      metadata: { projectId, taskId: planned.taskId, assigneeId },
    });
    await announceAssignee(tx, task!, audit);
    await complete(tx, planned);
    return planned;
  });
}
