/**
 * Who of the connected sockets may be sent something now (ARCHITECTURE §5.8, §6.3; CONVERSATIONS-PLAN
 * §5B). Asked of the database at every delivery, so a removal, a new role, an archived project or a
 * revoked session ends the frames from that moment, whether or not its announcement ever arrives.
 */
import { liveAccess, staffOnProjects, type createRepository } from "@repo/db";
import type { Server } from "socket.io";

import { channelRoom } from "./access-eviction.js";
import type { RealtimeSocketData } from "./index.js";

type LocalSocket = Awaited<ReturnType<Server["fetchSockets"]>>[number];

export function createLiveAccess(deps: { io: Server; repository: ReturnType<typeof createRepository> }) {
  const { io, repository } = deps;
  const dataOf = (socket: LocalSocket) => socket.data as RealtimeSocketData;

  /**
   * Those of these sockets of one workspace that still stand: the member with the role they
   * connected with, the account not deleted, the session not revoked, the workspace not suspended.
   * The rest are put out. `may` says which of `channelIds` a standing socket may be sent now.
   * One query answers all of it, so nothing that commits in between is half seen.
   */
  async function check(workspaceId: string, sockets: readonly LocalSocket[], channelIds: readonly string[] = []) {
    const rows = await liveAccess(
      repository.systemScope(workspaceId, "realtime delivery check"),
      [...new Set(sockets.map((socket) => dataOf(socket).sessionId))],
      channelIds,
    );
    const key = (data: RealtimeSocketData) => `${data.sessionId}\n${data.userId}\n${data.role}`;
    const open = new Map<string, Set<string>>();
    for (const row of rows) {
      const at = `${row.sessionId}\n${row.userId}\n${row.role}`;
      const own = open.get(at) ?? new Set<string>();
      if (row.channelId !== null) own.add(row.channelId);
      open.set(at, own);
    }
    const standing = sockets.filter((socket) => {
      const stands = open.has(key(dataOf(socket)));
      if (!stands) socket.disconnect(true);
      return stands;
    });
    return { standing, may: (socket: LocalSocket, channelId: string) => open.get(key(dataOf(socket)))?.has(channelId) === true };
  }

  const inRoom = async (workspaceId: string, room: string) => (await check(workspaceId, await io.local.in(room).fetchSockets())).standing;

  /** Those in a channel's room who may read it now; the others leave the room. */
  async function readers(workspaceId: string, channelId: string): Promise<LocalSocket[]> {
    const room = channelRoom(workspaceId, channelId);
    const sockets = await io.local.in(room).fetchSockets();
    if (sockets.length === 0) return [];
    const { standing, may } = await check(workspaceId, sockets, [channelId]);
    return standing.filter((socket) => {
      const stays = may(socket, channelId);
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

  /** Every socket and channel room of this node, asked again: one query for each workspace. */
  async function sweep() {
    const byWorkspace = new Map<string, LocalSocket[]>();
    for (const socket of await io.local.fetchSockets()) {
      byWorkspace.set(dataOf(socket).workspaceId, [...(byWorkspace.get(dataOf(socket).workspaceId) ?? []), socket]);
    }
    for (const [workspaceId, sockets] of byWorkspace) {
      const prefix = channelRoom(workspaceId, "");
      // The rooms as they are before the question: one joined meanwhile is not judged by it.
      const rooms = new Map(sockets.map((socket) => [socket, [...socket.rooms].filter((room) => room.startsWith(prefix))]));
      const channelIds = [...new Set([...rooms.values()].flat().map((room) => room.slice(prefix.length)))];
      const { standing, may } = await check(workspaceId, sockets, channelIds);
      for (const socket of standing) {
        for (const room of rooms.get(socket)!) if (!may(socket, room.slice(prefix.length))) socket.leave(room);
      }
    }
  }

  return { check, inRoom, readers, team, sweep };
}
