import { eq, users, workspaceMembers, type ScopedRepository } from "@repo/db";
import type { NotificationService } from "./notifications.js";

/** Tells someone that a new task is theirs. Never the person who made it. */
export async function notifyTaskAssigned(
  service: NotificationService | undefined,
  repo: ScopedRepository,
  task: { id: string; projectId: string; title: string; description?: string | null | undefined; assigneeId?: string | null | undefined },
  authorId: string,
) {
  if (!task.assigneeId || task.assigneeId === authorId) return;
  const person = async (userId: string) => {
    const [row] = await repo
      .select({ id: users.id, name: users.name, email: users.email })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.userId, userId))
      .limit(1);
    return row;
  };
  const author = await person(authorId);
  const assignee = await person(task.assigneeId);
  if (!assignee) return;
  await service?.notify({
    workspaceId: repo.workspaceId,
    userId: assignee.id,
    type: "task_assigned",
    title: `${author?.name ?? "Someone"} assigned you "${task.title}"`,
    body: task.description?.slice(0, 140) ?? "A new task is waiting for you.",
    linkUrl: `/projects/${encodeURIComponent(task.projectId)}`,
    recipientEmail: assignee.email,
    recipientName: assignee.name,
    dedupeKey: `task-assigned:${task.id}:${assignee.id}`,
  });
}
