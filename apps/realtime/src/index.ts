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
  projectMemberAssignments,
  scripts,
  workspaceMembers,
  workspaces,
} from "@repo/db";
import { findScriptWorkspace, findWorkspaceBySlug } from "@repo/db/lookups";
import {
  canConnectToWorkspaceRealtime,
  canEditScript,
  canViewScriptByVisibility,
  CHAT_EVENTS_CHANNEL,
  NOTIFICATIONS_CHANNEL,
  chatChannelEventSchema,
  chatServerEventSchema,
  chatTypingEventSchema,
  notificationServerEventSchema,
  type WorkspaceRole,
} from "@repo/shared";
import { Hocuspocus } from "@hocuspocus/server";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server, type Socket } from "socket.io";
import { WebSocketServer } from "ws";
import * as Y from "yjs";

import { startAccessEviction } from "./access-eviction.js";
import { canWriteWorkspaceRealtime } from "./realtime-policy.js";
import { validateRealtimeEnv } from "./env.js";

const port = Number(process.env.REALTIME_PORT ?? process.env.PORT ?? 4001);
const host = process.env.HOST ?? "0.0.0.0";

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
}

export function createRealtimeServer(options?: {
  databaseUrl?: string;
  redisUrl?: string;
  authSecret?: string;
  appUrl?: string;
  baseUrl?: string;
  rootDomain?: string;
}) {
  const effectiveEnv = {
    ...process.env,
    DATABASE_URL: options?.databaseUrl ?? process.env.DATABASE_URL,
    REDIS_URL: options?.redisUrl ?? process.env.REDIS_URL,
    BETTER_AUTH_SECRET: options?.authSecret ?? process.env.BETTER_AUTH_SECRET,
    API_URL: options?.baseUrl ?? process.env.API_URL,
    APP_URL: options?.appUrl ?? process.env.APP_URL,
    ROOT_DOMAIN: options?.rootDomain ?? process.env.ROOT_DOMAIN,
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

  const auth = createAuth({
    db: dbHandle.db,
    secret: options?.authSecret ?? process.env.BETTER_AUTH_SECRET!,
    baseURL: options?.baseUrl ?? process.env.API_URL!,
    appURL: options?.appUrl ?? process.env.APP_URL!,
    rootDomain: options?.rootDomain ?? process.env.ROOT_DOMAIN!,
    sendEmail: async () => undefined,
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
    cors: {
      origin: true,
      credentials: true,
    },
  });

  io.adapter(createAdapter(pubClient, subClient));

  // Server-authoritative notification events published by the API.
  void notificationEventsClient.subscribe(NOTIFICATIONS_CHANNEL);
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
    io.local
      .to(`ws:${event.workspaceId}:user:${event.userId}`)
      .emit("notification:new", event.notification);
  });

  // Access changes (§5.8): evict this node's sockets of a removed or re-roled member,
  // or take them out of the chat rooms of a project they lost.
  void startAccessEviction({
    io,
    subscriber: accessEventsClient,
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

  // Server-authoritative chat events published by the API.
  void chatEventsClient.subscribe(CHAT_EVENTS_CHANNEL);
  chatEventsClient.on("message", (channel, raw) => {
    if (channel !== CHAT_EVENTS_CHANNEL) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = chatServerEventSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const event = parsed.data;
    // Every realtime node consumes the API Redis event. Emit only to local
    // sockets so the Redis adapter does not rebroadcast it from every node.
    io.local.to(`ws:${event.workspaceId}:channel:${event.channelId}`).emit(
      "chat:event",
      event,
    );
  });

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

      const repo = repository.systemScope(ws.workspaceId, "realtime handshake");
      const [member] = await repo
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, ws.workspaceId),
            eq(workspaceMembers.userId, sessionResult.user.id),
          ),
        )
        .limit(1);

      if (!member || !canConnectToWorkspaceRealtime(member.role)) {
        return next(new Error("FORBIDDEN"));
      }

      (socket.data as RealtimeSocketData) = {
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
  const emitPresence = (workspaceId: string) => {
    const map = onlineByWorkspace.get(workspaceId);
    const onlineUserIds = map ? Array.from(map.keys()) : [];
    io.to(`ws:${workspaceId}`).emit("presence:update", { onlineUserIds });
  };

  io.on("connection", (socket: Socket) => {
    const data = socket.data as RealtimeSocketData;
    const wsRoom = `ws:${data.workspaceId}`;
    void socket.join(wsRoom);
    void socket.join(`${wsRoom}:user:${data.userId}`);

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

    const repo = repository.scoped({ workspaceId: data.workspaceId });

    const resolveWorkspaceStatus = async () => {
      const [workspace] = await repo
        .select({ status: workspaces.status })
        .from(workspaces)
        .where(eq(workspaces.id, data.workspaceId))
        .limit(1);
      return workspace?.status ?? "suspended";
    };

    const resolveAccessibleChannel = async (channelId: unknown) => {
      if (typeof channelId !== "string") return null;
      const [channel] = await repo
        .select({
          id: channels.id,
          workspaceId: channels.workspaceId,
          kind: channels.kind,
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
      if (
        !channel ||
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
        acknowledge?: (result: { ok: boolean; code?: string }) => void,
      ) => {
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
      if (!canWriteWorkspaceRealtime(await resolveWorkspaceStatus())) {
        socket.emit("chat:error", { code: "FORBIDDEN", reason: "read_only" });
        return;
      }
      const parsed = chatTypingEventSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit("chat:error", { code: "INVALID_EVENT" });
        return;
      }
      try {
        const channel = await resolveAccessibleChannel(parsed.data.channelId);
        const room = `${wsRoom}:channel:${parsed.data.channelId}`;
        if (!channel || !socket.rooms.has(room)) {
          socket.emit("chat:error", { code: "FORBIDDEN" });
          return;
        }
        socket.to(room).emit("chat:typing", {
          channelId: channel.id,
          userId: data.userId,
          userName: data.userName,
          isTyping: parsed.data.isTyping,
        });
      } catch (error) {
        console.error("Could not authorize chat typing event.", error);
        socket.emit("chat:error", { code: "SERVER_ERROR" });
      }
    });

    socket.on("chat:refresh", async (payload: unknown) => {
      if (!canWriteWorkspaceRealtime(await resolveWorkspaceStatus())) {
        socket.emit("chat:error", { code: "FORBIDDEN", reason: "read_only" });
        return;
      }
      const parsed = chatChannelEventSchema.safeParse(payload);
      if (!parsed.success) {
        socket.emit("chat:error", { code: "INVALID_EVENT" });
        return;
      }
      try {
        const channel = await resolveAccessibleChannel(parsed.data.channelId);
        const room = `${wsRoom}:channel:${parsed.data.channelId}`;
        if (!channel || !socket.rooms.has(room)) {
          socket.emit("chat:error", { code: "FORBIDDEN" });
          return;
        }
        socket.to(room).emit("chat:refresh", { channelId: channel.id });
      } catch (error) {
        console.error("Could not authorize chat refresh event.", error);
        socket.emit("chat:error", { code: "SERVER_ERROR" });
      }
    });
  });

  // Phase 6: Hocuspocus /yjs collaborative scripting server
  // A document is named by script alone, so its workspace is looked up first.
  const scriptScope = async (scriptId: string) => {
    const found = await findScriptWorkspace(dbHandle.db, scriptId);
    return found ? repository.systemScope(found.workspaceId, "script collaboration") : null;
  };

  const hocuspocus = new Hocuspocus({
    quiet: true,
    async onAuthenticate(ctx) {
      const cookieHeader = ctx.requestHeaders.get("cookie") ?? "";
      const sessionResult = await auth.api.getSession({
        headers: new Headers({ cookie: cookieHeader }),
      });
      if (!sessionResult?.user) {
        throw new Error("UNAUTHORIZED");
      }

      const scriptId = ctx.documentName.replace(/^script:/, "");
      const repo = await scriptScope(scriptId);
      const [script] = repo
        ? await repo.select().from(scripts).where(eq(scripts.id, scriptId)).limit(1)
        : [];
      if (!repo || !script) {
        throw new Error("SCRIPT_NOT_FOUND");
      }

      const [ws] = await repo
        .select({ status: workspaces.status })
        .from(workspaces)
        .where(eq(workspaces.id, script.workspaceId))
        .limit(1);
      if (!ws || ws.status === "suspended") {
        throw new Error("WORKSPACE_UNAVAILABLE");
      }

      const [member] = await repo
        .select({ id: workspaceMembers.id, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, script.workspaceId),
            eq(workspaceMembers.userId, sessionResult.user.id),
          ),
        )
        .limit(1);
      if (!member) {
        throw new Error("FORBIDDEN");
      }

      let isAssignedToProject = false;
      if (script.projectId) {
        const [assign] = await repo
          .select({ id: projectMemberAssignments.id })
          .from(projectMemberAssignments)
          .where(
            and(
              eq(projectMemberAssignments.projectId, script.projectId),
              eq(projectMemberAssignments.memberId, member.id),
            ),
          )
          .limit(1);
        isAssignedToProject = Boolean(assign);
      }

      if (
        !canViewScriptByVisibility({
          role: member.role,
          userId: sessionResult.user.id,
          visibility: script.visibility,
          createdByUserId: script.createdByUserId,
          allowedUserIds: script.allowedUserIds ?? [],
          isAssignedToProject,
        })
      ) {
        throw new Error("FORBIDDEN");
      }

      if (
        ws.status === "read_only" ||
        !canEditScript(member.role)
      ) {
        ctx.connectionConfig.readOnly = true;
      }

      return {
        userId: sessionResult.user.id,
        role: member.role,
        scriptId: script.id,
      };
    },
    async onLoadDocument(ctx) {
      const scriptId = ctx.documentName.replace(/^script:/, "");
      const repo = await scriptScope(scriptId);
      if (!repo) return;
      const [script] = await repo
        .select({ yjsState: scripts.yjsState })
        .from(scripts)
        .where(eq(scripts.id, scriptId))
        .limit(1);
      if (script?.yjsState) {
        const update = Buffer.from(script.yjsState, "base64");
        Y.applyUpdate(ctx.document, new Uint8Array(update));
      }
    },
    async onStoreDocument(ctx) {
      const scriptId = ctx.documentName.replace(/^script:/, "");
      const encoded = Buffer.from(Y.encodeStateAsUpdate(ctx.document)).toString(
        "base64",
      );
      const repo = await scriptScope(scriptId);
      if (!repo) return;
      await repo
        .update(scripts)
        .set({ yjsState: encoded, updatedAt: new Date() })
        .where(eq(scripts.id, scriptId));
    },
  });

  const yjsWss = new WebSocketServer({ noServer: true });
  yjsWss.on("connection", (ws, req) => {
    const webHeaders = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") webHeaders.set(k, v);
      else if (Array.isArray(v)) webHeaders.set(k, v.join(", "));
    }
    const webReq = new Request(
      `http://${req.headers.host ?? "localhost"}${req.url ?? "/yjs"}`,
      { headers: webHeaders },
    );
    hocuspocus.handleConnection(ws, webReq);
  });

  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = (req.url ?? "").split("?")[0] ?? "";
    if (pathname === "/yjs" || pathname.startsWith("/yjs/")) {
      yjsWss.handleUpgrade(req, socket, head, (ws) => {
        yjsWss.emit("connection", ws, req);
      });
    }
  });

  async function close() {
    yjsWss.close();
    hocuspocus.closeConnections();
    await io.close();
    await pubClient.quit().catch(() => undefined);
    await subClient.quit().catch(() => undefined);
    await chatEventsClient.quit().catch(() => undefined);
    await notificationEventsClient.quit().catch(() => undefined);
    await accessEventsClient.quit().catch(() => undefined);
    await dbHandle.close().catch(() => undefined);
  }

  return { httpServer, io, close };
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
