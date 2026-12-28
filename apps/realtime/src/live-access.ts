/**
 * Who of the connected sockets may be sent something now (ARCHITECTURE §5.8, §6.3; CONVERSATIONS-PLAN
 * §5B). Asked of the database at every delivery, so a removal, a new role, an archived project or a
 * revoked session ends the frames from that moment, whether or not its announcement ever arrives.
 */
import { and, chatChannelReaders, eq, inArray, isNull, staffOnProjects, users, workspaceMembers, workspaces, type createRepository, type Database } from "@repo/db";
import { liveSessionIds } from "@repo/db/lookups";
import type { Server } from "socket.io";

import { channelRoom } from "./access-eviction.js";
import type { RealtimeSocketData } from "./index.js";

type LocalSocket = Awaited<ReturnType<Server["fetchSockets"]>>[number];

export function createLiveAccess(deps: { io: Server; db: Database; repository: ReturnType<typeof createRepository> }) {
  const { io, db, repository } = deps;
  const dataOf = (socket: LocalSocket) => socket.data as RealtimeSocketData;

  /**
   * These sockets of one workspace that still stand: the member with the role they connected with,
   * the account not deleted, the session not revoked, the workspace not suspended. The rest are put out.
   */
  async function standing(workspaceId: string, sockets: readonly LocalSocket[]): Promise<LocalSocket[]> {
    if (sockets.length === 0) return [];
    const scope = repository.systemScope(workspaceId, "realtime delivery check");
    const [workspace] = await scope.select({ status: workspaces.status }).from(workspaces).limit(1);
    const members = await scope
      .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(inArray(workspaceMembers.userId, [...new Set(sockets.map((socket) => dataOf(socket).userId))]), isNull(users.deletedAt)));
    const roles = new Map(members.map((member) => [member.userId, member.role]));
    const sessions = await liveSessionIds(db, [...new Set(sockets.map((socket) => dataOf(socket).sessionId))]);
    return sockets.filter((socket) => {
      const data = dataOf(socket);
      const stands = workspace !== undefined && workspace.status !== "suspended" && roles.get(data.userId) === data.role && sessions.has(data.sessionId);
      if (!stands) socket.disconnect(true);
      return stands;
    });
  }

  const inRoom = async (workspaceId: string, room: string) => standing(workspaceId, await io.local.in(room).fetchSockets());

  /** Those in a channel's room who may read it now; the others leave the room. */
  async function readers(workspaceId: string, channelId: string): Promise<LocalSocket[]> {
    const room = channelRoom(workspaceId, channelId);
    const sockets = await inRoom(workspaceId, room);
    if (sockets.length === 0) return [];
    const scope = repository.systemScope(workspaceId, "realtime channel delivery");
    const may = new Set(
      (await chatChannelReaders(scope, channelId, { userIds: sockets.map((socket) => dataOf(socket).userId), live: true })).map((one) => one.userId),
    );
    return sockets.filter((socket) => {
      const stays = may.has(dataOf(socket).userId);
      if (!stays) socket.leave(room);
      return stays;
    });
  }

  /** For each standing socket of the team, which of these projects it may hear of. */
  async function team(workspaceId: string, projectIds: readonly string[]) {
    const sockets = await inRoom(workspaceId, `ws:${workspaceId}:staff`);
    const on = await staffOnProjects(
      repository.systemScope(workspaceId, "realtime workspace broadcast"),
      projectIds,
      sockets.map((socket) => dataOf(socket).userId),
    );
    return sockets.map((socket) => {
      const data = dataOf(socket);
      return {
        socket,
        manager: data.role === "agency_owner" || data.role === "project_manager",
        projectIds: on.filter((row) => row.userId === data.userId).map((row) => row.projectId),
      };
    });
  }

  /** Every socket and every channel room of this node, asked again. */
  async function sweep() {
    const byWorkspace = new Map<string, LocalSocket[]>();
    for (const socket of await io.local.fetchSockets()) {
      byWorkspace.set(dataOf(socket).workspaceId, [...(byWorkspace.get(dataOf(socket).workspaceId) ?? []), socket]);
    }
    for (const [workspaceId, sockets] of byWorkspace) {
      const prefix = channelRoom(workspaceId, "");
      const rooms = new Set((await standing(workspaceId, sockets)).flatMap((socket) => [...socket.rooms].filter((room) => room.startsWith(prefix))));
      for (const room of rooms) await readers(workspaceId, room.slice(prefix.length));
    }
  }

  return { standing, inRoom, readers, team, sweep };
}
