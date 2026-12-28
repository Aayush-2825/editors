import type { WorkspaceRole } from "@repo/shared";
import { and, eq, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { ScopedRepository } from "./repository/scoped.js";
import { channelMembers, channels, clientProjectAccess, projectMemberAssignments, projects, sessions, tasks, users, workspaceMembers, workspaces } from "./schema/tables.js";

export interface ChatChannelAccessActor {
  userId: string;
  role: WorkspaceRole | null | undefined;
}

export interface ChatChannelAccessTarget {
  id: string;
}

/**
 * Who may see a channel, as SQL over a `channels` row: the list form of `authorize(channel, "view")`
 * (CONVERSATIONS-PLAN §3B). `chat-access.test.ts` of `@repo/authz` holds the two to the same answer.
 * Both directions use it: the channels of a person, and the readers of a channel.
 */
export function channelVisibleTo(userId: SQL | string, role: SQL): SQL {
  const ws = channels.workspaceId;
  const project = channels.projectId;
  const live = sql`(${project} IS NULL OR EXISTS (SELECT 1 FROM ${projects} WHERE ${projects.workspaceId} = ${ws} AND ${projects.id} = ${project} AND ${projects.deletedAt} IS NULL))`;
  const assigned = sql`EXISTS (SELECT 1 FROM ${projectMemberAssignments} JOIN ${workspaceMembers} AS holder ON holder.id = ${projectMemberAssignments.memberId} AND holder.workspace_id = ${projectMemberAssignments.workspaceId}
    WHERE ${projectMemberAssignments.workspaceId} = ${ws} AND ${projectMemberAssignments.projectId} = ${project} AND holder.user_id = ${userId})`;
  const tasked = sql`EXISTS (SELECT 1 FROM ${tasks} WHERE ${tasks.workspaceId} = ${ws} AND ${tasks.projectId} = ${project} AND ${tasks.assigneeId} = ${userId})`;
  // A grant counts only while the project is still of the client's own company, and a client
  // channel is read only by the company it was made for, wherever its project has moved since.
  const granted = sql`EXISTS (SELECT 1 FROM ${clientProjectAccess} JOIN ${workspaceMembers} AS holder ON holder.id = ${clientProjectAccess.memberId} AND holder.workspace_id = ${clientProjectAccess.workspaceId}
    JOIN ${projects} ON ${projects.id} = ${clientProjectAccess.projectId} AND ${projects.workspaceId} = ${clientProjectAccess.workspaceId}
    WHERE ${clientProjectAccess.workspaceId} = ${ws} AND ${clientProjectAccess.projectId} = ${project} AND holder.user_id = ${userId} AND ${projects.clientId} = holder.client_id AND ${channels.clientId} = holder.client_id)`;
  const inDm = sql`EXISTS (SELECT 1 FROM ${channelMembers} WHERE ${channelMembers.workspaceId} = ${ws} AND ${channelMembers.channelId} = ${channels.id} AND ${channelMembers.userId} = ${userId} AND ${channelMembers.leftAt} IS NULL)`;
  const manager = sql`${role} IN ('agency_owner', 'project_manager')`;
  const scoped = sql`${role} IN ('editor', 'scriptwriter')`;
  const staff = sql`${role} IN ('agency_owner', 'project_manager', 'editor', 'scriptwriter')`;
  return sql`(${live} AND CASE ${channels.kind}
    WHEN 'workspace' THEN ${staff}
    WHEN 'project' THEN ${manager} OR (${scoped} AND (${assigned} OR ${tasked}))
    WHEN 'client' THEN ${manager} OR (${scoped} AND ${assigned}) OR (${role} = 'client_reviewer' AND ${granted})
    WHEN 'dm' THEN ${staff} AND ${inDm}
    ELSE false END)`;
}

/** The channels the actor may open, in one query however many there are. */
export const filterAccessibleChatChannels = async <Channel extends ChatChannelAccessTarget>(
  repo: ScopedRepository,
  actor: ChatChannelAccessActor,
  asked: readonly Channel[],
): Promise<Channel[]> => {
  if (asked.length === 0 || !actor.role) return [];
  const rows = await repo
    .select({ id: channels.id })
    .from(channels)
    .where(and(inArray(channels.id, asked.map((channel) => channel.id)), channelVisibleTo(actor.userId, sql`${actor.role}::text`)));
  const open = new Set(rows.map((row) => row.id));
  return asked.filter((channel) => open.has(channel.id));
};

export const canUserAccessChatChannel = async (repo: ScopedRepository, actor: ChatChannelAccessActor, channel: ChatChannelAccessTarget): Promise<boolean> =>
  (await filterAccessibleChatChannels(repo, actor, [channel])).length > 0;

/**
 * Who may read a channel now, in one query: everyone, or those of `userIds`. `live` leaves out the
 * channels of an archived project, where nothing is sent as it happens. A deleted account reads nothing.
 */
export async function chatChannelReaders(
  repo: ScopedRepository,
  channelId: string,
  options: { userIds?: readonly string[]; live?: boolean } = {},
): Promise<{ userId: string; role: WorkspaceRole; name: string }[]> {
  if (options.userIds?.length === 0) return [];
  return repo
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, name: users.name })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(channels, and(eq(channels.workspaceId, workspaceMembers.workspaceId), eq(channels.id, channelId)))
    .where(
      and(
        isNull(users.deletedAt),
        channelVisibleTo(sql`${workspaceMembers.userId}`, sql`${workspaceMembers.role}`),
        options.userIds ? inArray(workspaceMembers.userId, [...options.userIds]) : undefined,
        options.live
          ? sql`NOT EXISTS (SELECT 1 FROM ${projects} WHERE ${projects.workspaceId} = ${channels.workspaceId} AND ${projects.id} = ${channels.projectId} AND ${projects.status} = 'archived')`
          : undefined,
      ),
    );
}

/**
 * For the realtime server, in one statement and so one snapshot: which of these sessions still
 * stand (not revoked, its owner a member not deleted, the workspace not suspended), with the
 * member's role now, and which of `channelIds` that member may be sent, archived projects aside.
 * A row for each session and readable channel; one with `channelId` null where there is none.
 */
export async function liveAccess(repo: ScopedRepository, sessionIds: readonly string[], channelIds: readonly string[]) {
  if (sessionIds.length === 0) return [];
  const readable = and(
    eq(channels.workspaceId, workspaceMembers.workspaceId),
    channelIds.length > 0 ? inArray(channels.id, [...channelIds]) : sql`false`,
    channelVisibleTo(sql`${workspaceMembers.userId}`, sql`${workspaceMembers.role}`),
    sql`NOT EXISTS (SELECT 1 FROM ${projects} WHERE ${projects.workspaceId} = ${channels.workspaceId} AND ${projects.id} = ${channels.projectId} AND ${projects.status} = 'archived')`,
  );
  return repo
    .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, sessionId: sessions.id, channelId: channels.id })
    .from(workspaceMembers)
    .innerJoin(users, and(eq(users.id, workspaceMembers.userId), isNull(users.deletedAt)))
    .innerJoin(workspaces, and(eq(workspaces.id, workspaceMembers.workspaceId), sql`${workspaces.status} <> 'suspended'`))
    .innerJoin(sessions, and(eq(sessions.userId, workspaceMembers.userId), inArray(sessions.id, [...sessionIds]), gt(sessions.expiresAt, new Date())))
    .leftJoin(channels, readable);
}

/**
 * Which of these people are on each of these projects now: owners and project managers on every
 * one, editors and scriptwriters by assignment or a task in it. Clients are on none.
 */
export async function staffOnProjects(repo: ScopedRepository, projectIds: readonly string[], userIds: readonly string[]): Promise<{ userId: string; projectId: string }[]> {
  if (projectIds.length === 0 || userIds.length === 0) return [];
  const assigned = sql`EXISTS (SELECT 1 FROM ${projectMemberAssignments} WHERE ${projectMemberAssignments.workspaceId} = ${projects.workspaceId} AND ${projectMemberAssignments.projectId} = ${projects.id} AND ${projectMemberAssignments.memberId} = ${workspaceMembers.id})`;
  const tasked = sql`EXISTS (SELECT 1 FROM ${tasks} WHERE ${tasks.workspaceId} = ${projects.workspaceId} AND ${tasks.projectId} = ${projects.id} AND ${tasks.assigneeId} = ${workspaceMembers.userId})`;
  return repo
    .select({ userId: workspaceMembers.userId, projectId: projects.id })
    .from(workspaceMembers)
    .innerJoin(projects, eq(projects.workspaceId, workspaceMembers.workspaceId))
    .where(
      and(
        inArray(workspaceMembers.userId, [...userIds]),
        inArray(projects.id, [...projectIds]),
        sql`(${workspaceMembers.role} IN ('agency_owner', 'project_manager') OR (${workspaceMembers.role} IN ('editor', 'scriptwriter') AND (${assigned} OR ${tasked})))`,
      ),
    );
}
