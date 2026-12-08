import { createServer } from "node:http";
import { createAuth, createRedisClient, hasRole } from "@repo/auth";
import {
  and,
  channelMembers,
  channels,
  createDb,
  eq,
  workspaceMembers,
  workspaces,
} from "@repo/db";
import { canAccessWorkspaceChat, type WorkspaceRole } from "@repo/shared";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server, type Socket } from "socket.io";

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
}

export function createRealtimeServer(options?: {
  databaseUrl?: string;
  redisUrl?: string;
  authSecret?: string;
  appUrl?: string;
  baseUrl?: string;
  rootDomain?: string;
}) {
  const databaseUrl =
    options?.databaseUrl ??
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
  const redisUrl =
    options?.redisUrl ?? process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const pubClient = createRedisClient(redisUrl);
  const subClient = pubClient.duplicate();

  const auth = createAuth({
    db: dbHandle.db,
    secret:
      options?.authSecret ??
      process.env.BETTER_AUTH_SECRET ??
      "dev-realtime-secret-0123456789abcdef",
    baseURL: options?.baseUrl ?? process.env.API_URL ?? "http://localhost:4000",
    appURL: options?.appUrl ?? process.env.APP_URL ?? "http://localhost:3000",
    rootDomain: options?.rootDomain ?? process.env.ROOT_DOMAIN ?? "localhost",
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

      const [ws] = await dbHandle.db
        .select({ id: workspaces.id, slug: workspaces.slug, status: workspaces.status })
        .from(workspaces)
        .where(eq(workspaces.slug, slug.trim().toLowerCase()))
        .limit(1);

      if (!ws || ws.status === "suspended") {
        return next(new Error("WORKSPACE_UNAVAILABLE"));
      }

      const [member] = await dbHandle.db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, ws.id),
            eq(workspaceMembers.userId, sessionResult.user.id),
          ),
        )
        .limit(1);

      if (!member || !canAccessWorkspaceChat(member.role)) {
        return next(new Error("FORBIDDEN"));
      }

      (socket.data as RealtimeSocketData) = {
        userId: sessionResult.user.id,
        userName: sessionResult.user.name,
        workspaceId: ws.id,
        workspaceSlug: ws.slug,
        role: member.role,
      };
      return next();
    } catch (err) {
      return next(err instanceof Error ? err : new Error("AUTH_ERROR"));
    }
  });

  io.on("connection", (socket: Socket) => {
    const data = socket.data as RealtimeSocketData;
    const wsRoom = `ws:${data.workspaceId}`;
    void socket.join(wsRoom);

    socket.on("channel:join", async (channelId: string) => {
      if (typeof channelId !== "string" || !channelId) return;
      const [chan] = await dbHandle.db
        .select({ id: channels.id, kind: channels.kind })
        .from(channels)
        .where(
          and(
            eq(channels.id, channelId),
            eq(channels.workspaceId, data.workspaceId),
          ),
        )
        .limit(1);
      if (!chan) return;

      if (chan.kind === "dm") {
        const [mem] = await dbHandle.db
          .select({ id: channelMembers.id })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.channelId, chan.id),
              eq(channelMembers.userId, data.userId),
            ),
          )
          .limit(1);
        if (!mem) return;
      }

      await socket.join(`${wsRoom}:channel:${chan.id}`);
    });

    socket.on(
      "chat:typing",
      (payload: { channelId: string; isTyping: boolean }) => {
        if (!payload?.channelId) return;
        socket.to(`${wsRoom}:channel:${payload.channelId}`).emit("chat:typing", {
          channelId: payload.channelId,
          userId: data.userId,
          userName: data.userName,
          isTyping: Boolean(payload.isTyping),
        });
      },
    );

    socket.on(
      "chat:message",
      (payload: { channelId: string; message: unknown }) => {
        if (!payload?.channelId || !payload?.message) return;
        io.to(`${wsRoom}:channel:${payload.channelId}`).emit("chat:message", {
          channelId: payload.channelId,
          message: payload.message,
        });
      },
    );
  });

  async function close() {
    await io.close();
    await pubClient.quit().catch(() => undefined);
    await subClient.quit().catch(() => undefined);
    await dbHandle.pool.end().catch(() => undefined);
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
