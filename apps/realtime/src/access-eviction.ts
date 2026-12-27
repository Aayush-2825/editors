/**
 * Realtime eviction (§5.8, A8b). When access moves, the API publishes the change
 * on `realtime:access` after commit (and the worker republishes the durable
 * `member.access_changed` event). Every realtime node subscribes and acts on its
 * own sockets only (`io.local`, as for chat events), so two nodes never evict
 * twice and no node misses a socket it holds.
 *
 * - removed, role_changed: disconnect the user's sockets in that workspace. The
 *   next handshake loads the current role, or is refused with FORBIDDEN.
 * - grant_removed, assignment_removed: the user's sockets leave the chat-channel
 *   rooms of the affected projects; no reconnect needed. (There are no project
 *   rooms: a project's chat is a channel, and its room is `ws:{ws}:channel:{id}`.)
 *
 * - a workspace's status changed: `onWorkspaceStatus` reads what it is now.
 * - who may open a script changed: `onScriptAccess` asks for each who has it open.
 *
 * Evicting twice is harmless, so a duplicate message needs no bookkeeping.
 */
import {
  accessChangedEventSchema,
  REALTIME_ACCESS_CHANNEL,
  scriptAccessMessageSchema,
  workspaceStatusMessageSchema,
  type AccessChangedEvent,
} from "@repo/shared";
import type { Redis } from "ioredis";
import type { Server } from "socket.io";

export const userRoom = (workspaceId: string, userId: string) => `ws:${workspaceId}:user:${userId}`;
export const channelRoom = (workspaceId: string, channelId: string) => `ws:${workspaceId}:channel:${channelId}`;

export interface AccessEvictionOptions {
  readonly io: Server;
  /** A dedicated connection: a subscribed connection can run no other command. */
  readonly subscriber: Redis;
  /** The chat channels of these projects, for leaving their rooms. */
  readonly channelIdsForProjects: (workspaceId: string, projectIds: readonly string[]) => Promise<readonly string[]>;
  readonly log?: (message: string) => void;
  /** Also told of every change, for state that is not a Socket.IO socket (open script documents). */
  readonly afterChange?: (event: AccessChangedEvent) => Promise<void> | void;
  /** The workspace was locked, unlocked or suspended. */
  readonly onWorkspaceStatus?: (workspaceId: string) => Promise<void>;
  /** Who may open or edit a script changed. */
  readonly onScriptAccess?: (workspaceId: string, scriptId: string) => Promise<void>;
}

/** Applies one change to this node's sockets. Returns how many sockets it touched. */
export async function applyAccessChange(
  options: Pick<AccessEvictionOptions, "io" | "channelIdsForProjects">,
  event: AccessChangedEvent,
): Promise<number> {
  const room = userRoom(event.workspaceId, event.userId);
  const sockets = await options.io.local.in(room).fetchSockets();
  if (sockets.length === 0) return 0;

  if (event.change === "removed" || event.change === "role_changed") {
    options.io.local.in(room).disconnectSockets(true);
    return sockets.length;
  }

  const channelIds = await options.channelIdsForProjects(event.workspaceId, event.projectIds);
  if (channelIds.length > 0) {
    options.io.local.in(room).socketsLeave(channelIds.map((id) => channelRoom(event.workspaceId, id)));
  }
  return sockets.length;
}

export async function startAccessEviction(options: AccessEvictionOptions): Promise<{ stop: () => Promise<void> }> {
  const log = options.log ?? console.error;
  const onMessage = (channel: string, raw: string) => {
    if (channel !== REALTIME_ACCESS_CHANNEL) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const status = workspaceStatusMessageSchema.safeParse(json);
    if (status.success) {
      const { workspaceId } = status.data;
      options.onWorkspaceStatus?.(workspaceId).catch((error: unknown) =>
        log(`[realtime] Could not apply the status of workspace ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`),
      );
      return;
    }
    const script = scriptAccessMessageSchema.safeParse(json);
    if (script.success) {
      const { workspaceId, scriptId } = script.data;
      options.onScriptAccess?.(workspaceId, scriptId).catch((error: unknown) =>
        log(`[realtime] Could not check who has script ${scriptId} open: ${error instanceof Error ? error.message : String(error)}`),
      );
      return;
    }
    const parsed = accessChangedEventSchema.safeParse(json);
    if (!parsed.success) return;
    const failed = (error: unknown) =>
      log(`[realtime] Could not apply access change for ${parsed.data.userId}: ${error instanceof Error ? error.message : String(error)}`);
    applyAccessChange(options, parsed.data).catch(failed);
    Promise.resolve(options.afterChange?.(parsed.data)).catch(failed);
  };
  options.subscriber.on("message", onMessage);
  await options.subscriber.subscribe(REALTIME_ACCESS_CHANNEL);
  return {
    async stop() {
      options.subscriber.off("message", onMessage);
      await options.subscriber.unsubscribe(REALTIME_ACCESS_CHANNEL);
    },
  };
}
