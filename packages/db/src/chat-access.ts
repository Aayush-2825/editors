import { canAccessChatChannel, type WorkspaceRole } from "@repo/shared";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { ScopedRepository } from "./repository/scoped.js";
import {
  channelMembers,
  projectMemberAssignments,
  projects,
  tasks,
  workspaceMembers,
} from "./schema/tables.js";

export interface ChatChannelAccessActor {
  userId: string;
  role: WorkspaceRole | null | undefined;
}

async function deletedProjects(repo: ScopedRepository, ids: readonly (string | null)[]): Promise<Set<string>> {
  const asked = [...new Set(ids.filter((id) => id !== null))];
  if (asked.length === 0) return new Set();
  const rows = await repo.select({ id: projects.id }).from(projects).where(and(inArray(projects.id, asked), isNotNull(projects.deletedAt)));
  return new Set(rows.map((row) => row.id));
}

export interface ChatChannelAccessTarget {
  id: string;
  workspaceId: string;
  kind: "workspace" | "project" | "dm";
  projectId: string | null;
}

/**
 * The channels the actor may open, in at most four queries however many
 * channels there are: direct messages need membership; project channels need
 * the project (managers have every one) or a task in it. Those of a deleted
 * project are closed to everyone.
 */
export const filterAccessibleChatChannels = async <Channel extends ChatChannelAccessTarget>(
  repo: ScopedRepository,
  actor: ChatChannelAccessActor,
  channels: readonly Channel[],
): Promise<Channel[]> => {
  const may = (channel: Channel, facts: { isDmMember?: boolean; isProjectMember?: boolean }) =>
    canAccessChatChannel({
      role: actor.role,
      kind: channel.kind,
      hasProject: channel.projectId !== null,
      ...facts,
    });

  const dmIds = channels.filter((c) => c.kind === "dm").map((c) => c.id);
  const joined = new Set(
    dmIds.length === 0
      ? []
      : (
          await repo
            .select({ channelId: channelMembers.channelId })
            .from(channelMembers)
            .where(and(inArray(channelMembers.channelId, dmIds), eq(channelMembers.userId, actor.userId)))
        ).map((row) => row.channelId),
  );

  const deleted = await deletedProjects(repo, channels.map((c) => c.projectId));

  // Only project channels a role alone does not open need the caller's projects.
  const projectIds = channels
    .filter((c) => c.kind === "project" && c.projectId !== null && !may(c, {}))
    .map((c) => c.projectId!);
  const mine = new Set<string>();
  if (projectIds.length > 0) {
    const assigned = await repo
      .select({ projectId: projectMemberAssignments.projectId })
      .from(projectMemberAssignments)
      .innerJoin(workspaceMembers, eq(projectMemberAssignments.memberId, workspaceMembers.id))
      .where(
        and(eq(workspaceMembers.userId, actor.userId), inArray(projectMemberAssignments.projectId, projectIds)),
      );
    const tasked = await repo
      .select({ projectId: tasks.projectId })
      .from(tasks)
      .where(and(eq(tasks.assigneeId, actor.userId), inArray(tasks.projectId, projectIds)));
    for (const row of [...assigned, ...tasked]) mine.add(row.projectId);
  }

  return channels.filter((channel) =>
    !(channel.projectId !== null && deleted.has(channel.projectId)) &&
    may(channel, {
      isDmMember: joined.has(channel.id),
      isProjectMember: channel.projectId !== null && mine.has(channel.projectId),
    }),
  );
};

export const canUserAccessChatChannel = async (
  repo: ScopedRepository,
  actor: ChatChannelAccessActor,
  channel: ChatChannelAccessTarget,
): Promise<boolean> => (await filterAccessibleChatChannels(repo, actor, [channel])).length > 0;

/**
 * Of `candidates`, the people who may open `channel`, in at most two queries
 * however many people there are: the same rule as `filterAccessibleChatChannels`
 * (`canAccessChatChannel`), asked per person. A direct message needs membership,
 * a project channel needs the project (managers have every one) or a task in it.
 * Used to decide who a mention in a channel may notify.
 */
export const filterUsersWhoCanAccessChatChannel = async <Person extends { userId: string; role: WorkspaceRole | null | undefined }>(
  repo: ScopedRepository,
  channel: ChatChannelAccessTarget,
  candidates: readonly Person[],
): Promise<Person[]> => {
  const may = (person: Person, facts: { isDmMember?: boolean; isProjectMember?: boolean }) =>
    canAccessChatChannel({
      role: person.role,
      kind: channel.kind,
      hasProject: channel.projectId !== null,
      ...facts,
    });

  if (channel.projectId !== null && (await deletedProjects(repo, [channel.projectId])).size > 0) return [];

  const members = new Set<string>();
  if (channel.kind === "dm" && candidates.length > 0) {
    const rows = await repo
      .select({ userId: channelMembers.userId })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channel.id),
          inArray(channelMembers.userId, candidates.map((person) => person.userId)),
        ),
      );
    for (const row of rows) members.add(row.userId);
  }

  const projectPeople = new Set<string>();
  const projectId = channel.projectId;
  if (channel.kind === "project" && projectId !== null) {
    // Only people a role alone does not admit need the project facts.
    const needing = candidates.filter((person) => !may(person, {})).map((person) => person.userId);
    if (needing.length > 0) {
      const assigned = await repo
        .select({ userId: workspaceMembers.userId })
        .from(projectMemberAssignments)
        .innerJoin(workspaceMembers, eq(projectMemberAssignments.memberId, workspaceMembers.id))
        .where(and(eq(projectMemberAssignments.projectId, projectId), inArray(workspaceMembers.userId, needing)));
      const tasked = await repo
        .select({ userId: tasks.assigneeId })
        .from(tasks)
        .where(and(eq(tasks.projectId, projectId), inArray(tasks.assigneeId, needing)));
      for (const row of [...assigned, ...tasked]) if (row.userId) projectPeople.add(row.userId);
    }
  }

  return candidates.filter((person) =>
    may(person, { isDmMember: members.has(person.userId), isProjectMember: projectPeople.has(person.userId) }),
  );
};
