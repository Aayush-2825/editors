import { createServer } from "node:http";
import { createAuth, createRedisClient, hasRole } from "@repo/auth";
import {
  and,
  channels,
  canUserAccessChatChannel,
  createRepository,
  createDb,
  eq,
  inArray,
  isNull,
  isWorkspaceSlugActive,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from "@repo/db";
import { findWorkspaceBySlug, liveSessionIds } from "@repo/db/lookups";
import {
  canConnectToWorkspaceRealtime,
  CHAT_EVENTS_CHANNEL,
  NOTIFICATIONS_CHANNEL,
  chatChannelEventSchema,
  chatServerEventSchema,
  chatTypingEventSchema,
  notificationServerEventSchema,
  WORKSPACE_EVENTS_CHANNEL,
  workspaceEventSchema,
  type ChatServerEvent,
  type WorkspaceRole,
  type WorkspaceStatus,
} from "@repo/shared";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server, type Socket } from "socket.io";

import { startAccessEviction } from "./access-eviction.js";
import { createLiveAccess } from "./live-access.js";
import { createCanvasRooms } from "./canvas-rooms.js";
import { canWriteWorkspaceRealtime } from "./realtime-policy.js";
import { validateRealtimeEnv } from "./env.js";
import { startScriptLive } from "./script-live.js";
import { createScriptSync } from "./script-sync.js";
import { sweepWorkspaces } from "./status-sweep.js";
import { isAllowedSocketOrigin } from "./socket-origin.js";
import type { YjsLimits, YjsOriginConfig } from "./yjs-guard.js";

const port = Number(process.env.REALTIME_PORT ?? process.env.PORT ?? 4001);
const host = process.env.HOST ?? "0.0.0.0";

const CHAT_SIGNALS_CHANNEL = "codec:chat-signals";
interface ChatSignal {
  workspaceId: string;
  channelId: string;
  from: string;
  /** Absent for "fetch again". */
  typing?: { userId: string; userName: string; isTyping: boolean };
}

export const realtimeChannels: readonly WorkspaceRole[] = [
  "agency_owner",
  "project_manager",
  "editor",
  "scriptwriter",
];
export { hasRole };

export interface RealtimeSocketData {
  userId: string;
  userName: string;
  workspaceId: string;
  workspaceSlug: string;
  role: WorkspaceRole;
  workspaceStatus: string;
  /** The session the handshake came with; revoked, its row is gone while its cookie is still believed. */
  sessionId: string;
}

export function createRealtimeServer(options?: {
  databaseUrl?: string;
  redisUrl?: string;
  authSecret?: string;
  appUrl?: string;
  baseUrl?: string;
  rootDomain?: string;
  /** Overrides the `/yjs` size and connection limits (tests use small ones). */
  yjsLimits?: Partial<YjsLimits>;
  /** How often the workspaces and scripts open here are checked again (tests use a short one). */
  statusSweepMs?: number;
  /** How often every open socket is asked again who it is and what it may hear. */
  accessSweepMs?: number;
  /** How often the people watching a board are asked about again (tests use a short one). */
  canvasSweepMs?: number;
}) {
  const effectiveEnv = {
    ...process.env,
    DATABASE_URL: options?.databaseUrl ?? process.env.DATABASE_URL,
    REDIS_URL: options?.redisUrl ?? process.env.REDIS_URL,
    BETTER_AUTH_SECRET: options?.authSecret ?? process.env.BETTER_AUTH_SECRET,
    API_URL: options?.baseUrl ?? process.env.API_URL,
    APP_URL: options?.appUrl ?? process.env.APP_URL,
    ROOT_DOMAIN: options?.rootDomain ?? process.env.ROOT_DOMAIN,
    REALTIME_DOMAIN: process.env.REALTIME_DOMAIN,
  };
  validateRealtimeEnv(effectiveEnv);
  const databaseUrl = effectiveEnv.DATABASE_URL!;
  const redisUrl = effectiveEnv.REDIS_URL!;

  const dbHandle = createDb(databaseUrl);
  const repository = createRepository(dbHandle.db);
  const pubClient = createRedisClient(redisUrl);
  const subClient = pubClient.duplicate();
  const chatEventsClient = pubClient.duplicate();
  const notificationEventsClient = pubClient.duplicate();
  const accessEventsClient = pubClient.duplicate();
  const scriptEventsClient = pubClient.duplicate();
  const canvasEventsClient = pubClient.duplicate();
  // Without a listener an error event is thrown at whoever comes next. Each says so once for each outage.
  for (const [name, client] of Object.entries({ publish: pubClient, subscribe: subClient, chat: chatEventsClient, notifications: notificationEventsClient, access: accessEventsClient, scripts: scriptEventsClient, canvas: canvasEventsClient })) {
    let away = false;
    client.on("ready", () => (away = false));
    client.on("error", (error: Error) => {
      if (!away) console.error(`[realtime] Redis (${name}) cannot be reached: ${error.message}`);
      away = true;
    });
  }
  const subscribed = (what: string, subscription: Promise<unknown>) =>
    void subscription.catch((error: unknown) => console.error(`[realtime] Could not subscribe to ${what}:`, error instanceof Error ? error.message : String(error)));

  const auth = createAuth({
    db: dbHandle.db,
    secret: options?.authSecret ?? process.env.BETTER_AUTH_SECRET!,
    baseURL: options?.baseUrl ?? process.env.API_URL!,
    appURL: options?.appUrl ?? process.env.APP_URL!,
    rootDomain: options?.rootDomain ?? process.env.ROOT_DOMAIN!,
    sendEmail: async () => undefined,
  });

  const origins: YjsOriginConfig = {
    rootDomain: effectiveEnv.ROOT_DOMAIN!,
    appUrl: effectiveEnv.APP_URL!,
    apiUrl: effectiveEnv.API_URL!,
    ...(effectiveEnv.REALTIME_DOMAIN ? { realtimeDomain: effectiveEnv.REALTIME_DOMAIN.toLowerCase() } : {}),
  };
  const mayConnect = (origin: string | undefined) =>
    isAllowedSocketOrigin(origin, origins, (slug) => isWorkspaceSlugActive(dbHandle.db, slug)).catch((error: unknown) => {
      console.error("[realtime] Could not check an origin:", error instanceof Error ? error.message : String(error));
      return false;
    });

  const scriptSync = createScriptSync({
    db: dbHandle.db,
    repository,
    auth,
    mayConnect,
    ...(options?.yjsLimits ? { limits: options.yjsLimits } : {}),
  });

  const httpServer = createServer((req, res) => {
    if (req.url === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: "realtime" }));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  const io = new Server(httpServer, {
    path: "/socket.io",
    // Who may read an answer. A WebSocket is not held to it, so the handshake itself is refused too.
    cors: {
      origin: (origin, answer) => void mayConnect(origin).then((allowed) => answer(null, allowed && origin !== undefined)),
      credentials: true,
    },
    allowRequest: (req, answer) => void mayConnect(req.headers.origin).then((allowed) => answer(null, allowed)),
  });

  io.adapter(createAdapter(pubClient, subClient));

  const access = createLiveAccess({ io, repository });
  // Deliveries of one room go out in the order they came in, although each is checked first.
  const queues = new Map<string, Promise<void>>();
  const inTurn = (key: string, deliver: () => Promise<void>) => {
    const next = (queues.get(key) ?? Promise.resolve())
      .then(deliver)
      // Nothing is sent when the check cannot be made: a reader fetches on reconnect and focus.
      .catch((error: unknown) => console.error("[realtime] Could not deliver an event:", error instanceof Error ? error.message : String(error)))
      .finally(() => {
        if (queues.get(key) === next) queues.delete(key);
      });
    queues.set(key, next);
  };
  let checkingAccess = false;
  const accessSweep = setInterval(() => {
    if (checkingAccess) return;
    checkingAccess = true;
    access
      .sweep()
      .catch((error: unknown) => console.error("[realtime] Could not check open sockets:", error instanceof Error ? error.message : String(error)))
      .finally(() => (checkingAccess = false));
  }, options?.accessSweepMs ?? 5_000);
  /** A client is told only that something is there to fetch: no words, no reaction, no name. */
  const forSocket = (role: WorkspaceRole, event: ChatServerEvent) =>
    role === "client_reviewer"
      ? { type: event.type, workspaceId: event.workspaceId, channelId: event.channelId, messageId: event.messageId, seq: event.seq }
      : event;

  // Server-authoritative notification events published by the API.
  subscribed("notifications", notificationEventsClient.subscribe(NOTIFICATIONS_CHANNEL));
  notificationEventsClient.on("message", (channel, raw) => {
    if (channel !== NOTIFICATIONS_CHANNEL) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = notificationServerEventSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const event = parsed.data;
    const room = `ws:${event.workspaceId}:user:${event.userId}`;
    const { channelId, notification } = event;
    inTurn(room, async () => {
      const sockets = await io.local.in(room).fetchSockets();
      if (sockets.length === 0) return;
      const { standing, may } = await access.check(event.workspaceId, sockets, channelId ? [channelId] : []);
      for (const socket of standing) {
        if (channelId && !may(socket, channelId)) continue;
        // A chat notice quotes the message and names its channel: a client is told neither by socket.
        const quiet = channelId && (socket.data as RealtimeSocketData).role === "client_reviewer";
        socket.emit("notification:new", quiet ? { ...notification, title: "New chat message", body: "Open the chat to read it." } : notification);
      }
    });
  });

  const statusOf = async (workspaceId: string): Promise<WorkspaceStatus> => {
    const [workspace] = await repository
      .systemScope(workspaceId, "realtime workspace status")
      .select({ status: workspaces.status })
      .from(workspaces)
      .limit(1);
    return workspace?.status ?? "suspended";
  };
  const applyStatus = async (workspaceId: string, status: WorkspaceStatus) => {
    // Chat asks for the status at every event; a suspended workspace is not listened to either.
    if (status === "suspended") io.local.in(`ws:${workspaceId}`).disconnectSockets(true);
    await scriptSync.recheckWorkspace(workspaceId, status);
  };
  // A message is lost while Redis or the database is away, and nobody sends it again.
  const sweepStatuses = async () => {
    const open = scriptSync.workspaceIds();
    for (const socket of io.of("/").sockets.values()) open.add((socket.data as RealtimeSocketData).workspaceId);
    await sweepWorkspaces(
      open,
      async (id) => applyStatus(id, await statusOf(id)),
      (id, error) => console.error(`[realtime] Could not read the status of workspace ${id}:`, error instanceof Error ? error.message : String(error)),
    );
  };
  let sweeping = false;
  const sweep = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    sweepStatuses()
      .then(() => scriptSync.recheckAll())
      .catch((error: unknown) => console.error("[realtime] Could not read the workspaces' statuses:", error instanceof Error ? error.message : String(error)))
      .finally(() => (sweeping = false));
  }, options?.statusSweepMs ?? 60_000);

  // Live boards, staff only. Every five seconds is what a removal is promised (CANVAS-MODE-PLAN §11).
  const canvasRooms = createCanvasRooms({ io, repository, auth, subscriber: canvasEventsClient, sweepMs: options?.canvasSweepMs ?? 5_000 });
  subscribed("boards", canvasRooms.subscribed);

  // Access changes (§5.8): evict this node's sockets of a removed or re-roled member,
  // or take them out of the chat rooms of a project they lost.
  void startAccessEviction({
    io,
    subscriber: accessEventsClient,
    // Open script documents are not Socket.IO sockets: ask them again too.
    afterChange: async (event) => {
      await Promise.all([scriptSync.recheck(event), canvasRooms.recheck(event)]);
    },
    onWorkspaceStatus: async (workspaceId) => applyStatus(workspaceId, await statusOf(workspaceId)),
    onScriptAccess: (workspaceId, scriptId) => scriptSync.recheckScript(workspaceId, scriptId),
    channelIdsForProjects: async (workspaceId, projectIds) => {
      if (projectIds.length === 0) return [];
      const rows = await repository
        .systemScope(workspaceId, "realtime access eviction")
        .select({ id: channels.id })
        .from(channels)
        .where(inArray(channels.projectId, [...projectIds]));
      return rows.map((row) => row.id);
    },
  }).catch((error: unknown) => {
    console.error("[realtime] Could not subscribe to access changes:", error instanceof Error ? error.message : String(error));
  });

  subscribed("requests about scripts", startScriptLive({ subscriber: scriptEventsClient, redis: pubClient, scripts: scriptSync }));

  // Typing and "fetch again" come from one socket, on one node: each node tells its own readers.
  const signalsClient = pubClient.duplicate();
  signalsClient.on("error", (error: Error) => console.error(`[realtime] Redis (signals) cannot be reached: ${error.message}`));
  subscribed("chat signals", signalsClient.subscribe(CHAT_SIGNALS_CHANNEL));
  signalsClient.on("message", (_channel, raw) => {
    // Only realtime nodes publish here.
    const signal = JSON.parse(raw) as ChatSignal;
    inTurn(`ws:${signal.workspaceId}:channel:${signal.channelId}`, async () => {
      for (const reader of await access.readers(signal.workspaceId, signal.channelId)) {
        if (reader.id === signal.from) continue;
        if (!signal.typing) reader.emit("chat:refresh", { channelId: signal.channelId });
        // No client is told who types.
        else if ((reader.data as RealtimeSocketData).role !== "client_reviewer") reader.emit("chat:typing", { channelId: signal.channelId, ...signal.typing });
      }
    });
  });
  const signal = (message: ChatSignal) => pubClient.publish(CHAT_SIGNALS_CHANNEL, JSON.stringify(message));

  // Server-authoritative chat events published by the API.
  subscribed("chat events", chatEventsClient.subscribe(CHAT_EVENTS_CHANNEL));
  subscribed("workspace events", chatEventsClient.subscribe(WORKSPACE_EVENTS_CHANNEL));
  chatEventsClient.on("message", (channel, raw) => {
    if (channel !== CHAT_EVENTS_CHANNEL && channel !== WORKSPACE_EVENTS_CHANNEL) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    if (channel === WORKSPACE_EVENTS_CHANNEL) {
      const change = workspaceEventSchema.safeParse(parsedJson);
      if (!change.success) return;
      const { workspaceId, projectIds, resource } = change.data;
      inTurn(`ws:${workspaceId}:staff`, async () => {
        for (const reader of await access.team(workspaceId, projectIds)) {
          if (!reader.manager && reader.projectIds.length === 0) continue;
          reader.socket.emit("workspace:invalidate", { queryKeys: [[resource], ...reader.projectIds.map((id) => ["projects", id])] });
        }
      });
      return;
    }
    const parsed = chatServerEventSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const event = parsed.data;
    // Every realtime node consumes the API Redis event. Emit only to local
    // sockets so the Redis adapter does not rebroadcast it from every node.
    inTurn(`ws:${event.workspaceId}:channel:${event.channelId}`, async () => {
      for (const socket of await access.readers(event.workspaceId, event.channelId)) {
        socket.emit("chat:event", forSocket((socket.data as RealtimeSocketData).role, event));
      }
    });
  });

  /**
   * The person's place in the workspace as the database has it now, or null once they left it or
   * deleted their account. A session cookie is good for five minutes after either, and a deleted
   * account keeps its memberships.
   */
  const memberOf = async (workspaceId: string, userId: string) => {
    const [member] = await repository
      .systemScope(workspaceId, "realtime handshake")
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.userId, userId), isNull(users.deletedAt)))
      .limit(1);
    return member ?? null;
  };

  io.use(async (socket, next) => {
    try {
      const cookieHeader = socket.handshake.headers.cookie ?? "";
      const slug =
        (socket.handshake.auth?.workspaceSlug as string | undefined) ||
        (socket.handshake.query?.workspaceSlug as string | undefined) ||
        "";

      if (!slug) {
        return next(new Error("WORKSPACE_REQUIRED"));
      }

      const sessionResult = await auth.api.getSession({
        headers: new Headers({ cookie: cookieHeader }),
      });

      if (!sessionResult?.user) {
        return next(new Error("UNAUTHORIZED"));
      }

      const workspaceSlug = slug.trim().toLowerCase();
      const ws = await findWorkspaceBySlug(dbHandle.db, workspaceSlug);

      if (!ws || ws.status === "suspended") {
        return next(new Error("WORKSPACE_UNAVAILABLE"));
      }

      const member = await memberOf(ws.workspaceId, sessionResult.user.id);
      if (!member || !canConnectToWorkspaceRealtime(member.role)) {
        return next(new Error("FORBIDDEN"));
      }

      const sessionId = sessionResult.session.id;
      if (!(await liveSessionIds(dbHandle.db, [sessionId])).has(sessionId)) {
        return next(new Error("UNAUTHORIZED"));
      }

      (socket.data as RealtimeSocketData) = {
        sessionId,
        userId: sessionResult.user.id,
        userName: sessionResult.user.name,
        workspaceId: ws.workspaceId,
        workspaceSlug,
        role: member.role,
        workspaceStatus: ws.status,
      };
      return next();
    } catch (err) {
      return next(err instanceof Error ? err : new Error("AUTH_ERROR"));
    }
  });

  const onlineByWorkspace = new Map<string, Map<string, number>>();
  // Who is online is the team's to know.
  const emitPresence = (workspaceId: string) => {
    const room = `ws:${workspaceId}:staff`;
    inTurn(`${room}:presence`, async () => {
      const onlineUserIds = Array.from(onlineByWorkspace.get(workspaceId)?.keys() ?? []);
      for (const socket of await access.inRoom(workspaceId, room)) socket.emit("presence:update", { onlineUserIds });
    });
  };

  io.on("connection", (socket: Socket) => {
    const data = socket.data as RealtimeSocketData;
    const wsRoom = `ws:${data.workspaceId}`;
    void socket.join(wsRoom);
    void socket.join(`${wsRoom}:user:${data.userId}`);
    if (data.role !== "client_reviewer") void socket.join(`${wsRoom}:staff`);
    // A change between the handshake's check and this moment found no socket here to put out.
    memberOf(data.workspaceId, data.userId).then(
      (member) => {
        if (member?.role !== data.role) socket.disconnect(true);
      },
      (error: unknown) => {
        console.error("[realtime] Could not check a connection again:", error instanceof Error ? error.message : String(error));
        socket.disconnect(true);
      },
    );

    let wsOnline = onlineByWorkspace.get(data.workspaceId);
    if (!wsOnline) {
      wsOnline = new Map();
      onlineByWorkspace.set(data.workspaceId, wsOnline);
    }
    wsOnline.set(data.userId, (wsOnline.get(data.userId) ?? 0) + 1);
    emitPresence(data.workspaceId);

    socket.on("disconnect", () => {
      const map = onlineByWorkspace.get(data.workspaceId);
      if (map) {
        const next = (map.get(data.userId) ?? 1) - 1;
        if (next <= 0) map.delete(data.userId);
        else map.set(data.userId, next);
      }
      emitPresence(data.workspaceId);
    });

    canvasRooms.attach(socket);

    const repo = repository.scoped({ workspaceId: data.workspaceId });

    const resolveAccessibleChannel = async (channelId: unknown) => {
      if (typeof channelId !== "string") return null;
      const [channel] = await repo
        .select({
          id: channels.id,
          projectId: channels.projectId,
        })
        .from(channels)
        .where(
          and(
            eq(channels.id, channelId),
            eq(channels.workspaceId, data.workspaceId),
            eq(channels.isArchived, false),
          ),
        )
        .limit(1);
      // Nothing is sent as it happens in an archived project's channel.
      const [archived] = channel?.projectId
        ? await repo.select({ id: projects.id }).from(projects).where(and(eq(projects.id, channel.projectId), eq(projects.status, "archived"))).limit(1)
        : [];
      if (
        !channel ||
        archived ||
        !(await canUserAccessChatChannel(
          repo,
          {
            userId: data.userId,
            role: data.role,
          },
          channel,
        ))
      ) {
        return null;
      }
      return channel;
    };

    socket.on(
      "channel:join",
      async (
        channelId: unknown,
        sent?: unknown,
      ) => {
        // Whatever was sent in its place: calling one that is not a function would end the process.
        const acknowledge = typeof sent === "function" ? (sent as (result: { ok: boolean; code?: string }) => void) : undefined;
        try {
          const channel = await resolveAccessibleChannel(channelId);
          if (!channel) {
            acknowledge?.({ ok: false, code: "FORBIDDEN" });
            return;
          }
          await socket.join(`${wsRoom}:channel:${channel.id}`);
          socket.emit("channel:joined", { channelId: channel.id });
          acknowledge?.({ ok: true });
        } catch (error) {
          console.error("Could not authorize chat channel join.", error);
          acknowledge?.({ ok: false, code: "SERVER_ERROR" });
        }
      },
    );

    socket.on("channel:leave", (channelId: unknown) => {
      if (typeof channelId === "string" && channelId) {
        void socket.leave(`${wsRoom}:channel:${channelId}`);
      }
    });

    socket.on("chat:typing", async (payload: unknown) => {
      try {
        if (!canWriteWorkspaceRealtime(await statusOf(data.workspaceId))) {
          socket.emit("chat:error", { code: "FORBIDDEN", reason: "read_only" });
          return;
        }
        const parsed = chatTypingEventSchema.safeParse(payload);
        if (!parsed.success) {
          socket.emit("chat:error", { code: "INVALID_EVENT" });
          return;
        }
        const channel = await resolveAccessibleChannel(parsed.data.channelId);
        const room = `${wsRoom}:channel:${parsed.data.channelId}`;
        if (!channel || !socket.rooms.has(room)) {
          socket.emit("chat:error", { code: "FORBIDDEN" });
          return;
        }
        // A sender who has since lost the channel says nothing in it.
        const readers = await access.readers(data.workspaceId, channel.id);
        if (!readers.some((reader) => reader.id === socket.id)) return;
        await signal({ workspaceId: data.workspaceId, channelId: channel.id, from: socket.id, typing: { userId: data.userId, userName: data.userName, isTyping: parsed.data.isTyping } });
      } catch (error) {
        console.error("Could not authorize chat typing event.", error);
        socket.emit("chat:error", { code: "SERVER_ERROR" });
      }
    });

    socket.on("chat:refresh", async (payload: unknown) => {
      try {
        if (!canWriteWorkspaceRealtime(await statusOf(data.workspaceId))) {
          socket.emit("chat:error", { code: "FORBIDDEN", reason: "read_only" });
          return;
        }
        const parsed = chatChannelEventSchema.safeParse(payload);
        if (!parsed.success) {
          socket.emit("chat:error", { code: "INVALID_EVENT" });
          return;
        }
        const channel = await resolveAccessibleChannel(parsed.data.channelId);
        const room = `${wsRoom}:channel:${parsed.data.channelId}`;
        if (!channel || !socket.rooms.has(room)) {
          socket.emit("chat:error", { code: "FORBIDDEN" });
          return;
        }
        const readers = await access.readers(data.workspaceId, channel.id);
        if (!readers.some((reader) => reader.id === socket.id)) return;
        await signal({ workspaceId: data.workspaceId, channelId: channel.id, from: socket.id });
      } catch (error) {
        console.error("Could not authorize chat refresh event.", error);
        socket.emit("chat:error", { code: "SERVER_ERROR" });
      }
    });
  });

  // `/yjs`: collaborative scripts. Socket.IO serves its own path.
  httpServer.on("upgrade", (req, socket, head) => {
    scriptSync.handleUpgrade(req, socket, head);
  });

  async function close() {
    clearInterval(sweep);
    clearInterval(accessSweep);
    scriptSync.close();
    canvasRooms.close();
    await io.close();
    await pubClient.quit().catch(() => undefined);
    await subClient.quit().catch(() => undefined);
    await chatEventsClient.quit().catch(() => undefined);
    await signalsClient.quit().catch(() => undefined);
    await notificationEventsClient.quit().catch(() => undefined);
    await accessEventsClient.quit().catch(() => undefined);
    await scriptEventsClient.quit().catch(() => undefined);
    await canvasEventsClient.quit().catch(() => undefined);
    await dbHandle.close().catch(() => undefined);
  }

  return { httpServer, io, hocuspocus: scriptSync.hocuspocus, close };
}

const isEntrypoint =
  typeof process !== "undefined" &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isEntrypoint) {
  const { httpServer, close } = createRealtimeServer();
  httpServer.listen(port, host, () => {
    console.log(`Realtime server listening on http://${host}:${port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down realtime server...`);
    void close().then(() => process.exit(0));
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
