import { canAccessChatChannel, type WorkspaceRole } from "@repo/shared";
import { and, eq } from "drizzle-orm";
import type { ScopedRepository } from "./repository/scoped.js";
import {
  channelMembers,
  projectMemberAssignments,
  tasks,
  workspaceMembers,
} from "./schema/tables.js";

export interface ChatChannelAccessActor {
  userId: string;
  role: WorkspaceRole | null | undefined;
  isPlatformAdmin?: boolean;
}

export interface ChatChannelAccessTarget {
  id: string;
  workspaceId: string;
  kind: "workspace" | "project" | "dm";
  projectId: string | null;
}

export const canUserAccessChatChannel = async (
  repo: ScopedRepository,
  actor: ChatChannelAccessActor,
  channel: ChatChannelAccessTarget,
): Promise<boolean> => {
  if (channel.kind === "workspace") {
    return canAccessChatChannel({
      role: actor.role,
      isPlatformAdmin: actor.isPlatformAdmin,
      kind: channel.kind,
    });
  }

  if (channel.kind === "dm") {
    const [membership] = await repo
      .select({ id: channelMembers.id })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channel.id),
          eq(channelMembers.workspaceId, channel.workspaceId),
          eq(channelMembers.userId, actor.userId),
        ),
      )
      .limit(1);

    return canAccessChatChannel({
      role: actor.role,
      isPlatformAdmin: actor.isPlatformAdmin,
      kind: channel.kind,
      isDmMember: Boolean(membership),
    });
  }

  if (!channel.projectId) return false;
  if (
    canAccessChatChannel({
      role: actor.role,
      isPlatformAdmin: actor.isPlatformAdmin,
      kind: channel.kind,
      hasProject: true,
    })
  ) {
    return true;
  }

  const [workspaceMember] = await repo
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, channel.workspaceId),
        eq(workspaceMembers.userId, actor.userId),
      ),
    )
    .limit(1);
  if (!workspaceMember) return false;

  const [assignment] = await repo
    .select({ id: projectMemberAssignments.id })
    .from(projectMemberAssignments)
    .where(
      and(
        eq(projectMemberAssignments.workspaceId, channel.workspaceId),
        eq(projectMemberAssignments.projectId, channel.projectId),
        eq(projectMemberAssignments.memberId, workspaceMember.id),
      ),
    )
    .limit(1);
  if (assignment) return true;

  const [assignedTask] = await repo
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.workspaceId, channel.workspaceId),
        eq(tasks.projectId, channel.projectId),
        eq(tasks.assigneeId, actor.userId),
      ),
    )
    .limit(1);

  return Boolean(assignedTask);
};
