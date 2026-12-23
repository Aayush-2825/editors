/**
 * Eviction across two realtime instances sharing one Redis (§5.8): a message on
 * `realtime:access` is acted on by every node, each for its own sockets only.
 * The two servers here have the handshake stubbed (identity from the client's
 * `auth`); what is under test is the subscriber, the room names and `io.local`.
 */
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdapter } from "@socket.io/redis-adapter";
import { REALTIME_ACCESS_CHANNEL, type AccessChangedEvent } from "@repo/shared";
import { Redis } from "ioredis";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { channelRoom, startAccessEviction, userRoom } from "./access-eviction.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const WS = "ws-eviction";
const PROJECT_CHANNELS: Record<string, string[]> = { "project-1": ["chan-1"] };

const statusSeen: string[] = [];

interface Node {
  readonly io: Server;
  readonly http: HttpServer;
  readonly port: number;
  readonly clients: Redis[];
  stop: () => Promise<void>;
}

async function startNode(): Promise<Node> {
  const http = createServer();
  const pub = new Redis(REDIS_URL);
  const sub = pub.duplicate();
  const access = pub.duplicate();
  const io = new Server(http, { path: "/socket.io" });
  io.adapter(createAdapter(pub, sub));
  io.use((socket, next) => {
    const { userId } = socket.handshake.auth as { userId?: string };
    if (!userId) return next(new Error("UNAUTHORIZED"));
    socket.data = { userId, workspaceId: WS };
    next();
  });
  io.on("connection", (socket) => {
    void socket.join(userRoom(WS, socket.data.userId));
    socket.on("channel:join", async (channelId: string, ack: () => void) => {
      await socket.join(channelRoom(WS, channelId));
      ack();
    });
  });
  const eviction = await startAccessEviction({
    io,
    subscriber: access,
    channelIdsForProjects: async (_workspaceId, projectIds) => projectIds.flatMap((id) => PROJECT_CHANNELS[id] ?? []),
    onWorkspaceStatus: async (workspaceId) => void statusSeen.push(workspaceId),
    log: () => undefined,
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    io,
    http,
    port: (http.address() as AddressInfo).port,
    clients: [pub, sub, access],
    async stop() {
      await eviction.stop().catch(() => undefined);
      await io.close();
      await Promise.all([pub, sub, access].map((client) => client.quit().catch(() => undefined)));
    },
  };
}

let nodes: Node[] = [];
let publisher: Redis;
const sockets: ClientSocket[] = [];

async function join(node: Node, userId: string): Promise<ClientSocket> {
  const socket = connect(`http://127.0.0.1:${node.port}`, { path: "/socket.io", auth: { userId }, transports: ["websocket"], reconnection: false });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  return socket;
}
const joinChannel = (socket: ClientSocket, channelId: string) =>
  new Promise<void>((resolve) => socket.emit("channel:join", channelId, () => resolve()));
const disconnected = (socket: ClientSocket) =>
  new Promise<string>((resolve) => (socket.connected ? socket.once("disconnect", resolve) : resolve("already")));
const publish = (event: Omit<AccessChangedEvent, "workspaceId">) =>
  publisher.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: WS, ...event }));
const settle = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
/** The distinct sockets in a room, across both nodes (de-duplicated defensively; the doubled counts seen in CI came from tsc compiling this test into dist/, fixed by building with tsconfig.build.json). */
const inRoom = async (room: string) => new Set((await nodes[0]!.io.in(room).fetchSockets()).map((socket) => socket.id)).size;

beforeAll(async () => {
  nodes = [await startNode(), await startNode()];
  publisher = new Redis(REDIS_URL);
  // Both subscribers are attached before the first publish.
  await settle(200);
});
afterAll(async () => {
  for (const socket of sockets) socket.disconnect();
  await Promise.all(nodes.map((node) => node.stop()));
  await publisher.quit().catch(() => undefined);
});

describe("access eviction across two realtime instances", () => {
  it("disconnects a removed member's sockets on both instances and leaves others alone", async () => {
    const [a1, a2, b1] = await Promise.all([join(nodes[0]!, "removed"), join(nodes[1]!, "removed"), join(nodes[0]!, "bystander")]);
    const gone = Promise.all([disconnected(a1), disconnected(a2)]);
    await publish({ userId: "removed", change: "removed", projectIds: [] });
    expect(await gone).toEqual(["io server disconnect", "io server disconnect"]);
    await settle();
    expect(b1.connected).toBe(true);
    expect(await inRoom(userRoom(WS, "removed"))).toBe(0);
  });

  it("disconnects on a role change, so the next handshake loads the new role", async () => {
    const [a1, a2] = await Promise.all([join(nodes[0]!, "promoted"), join(nodes[1]!, "promoted")]);
    const gone = Promise.all([disconnected(a1), disconnected(a2)]);
    await publish({ userId: "promoted", change: "role_changed", projectIds: [] });
    expect(await gone).toEqual(["io server disconnect", "io server disconnect"]);
    // Reconnecting is allowed: the stub handshake accepts, as the real one does for a still-valid member.
    const again = await join(nodes[1]!, "promoted");
    expect(again.connected).toBe(true);
  });

  for (const change of ["grant_removed", "assignment_removed"] as const) {
    it(`${change}: leaves the project's chat rooms on both instances and stays connected`, async () => {
      const user = `member-${change}`;
      const [a1, a2] = await Promise.all([join(nodes[0]!, user), join(nodes[1]!, user)]);
      for (const socket of [a1, a2]) {
        await joinChannel(socket, "chan-1");
        await joinChannel(socket, `chan-other-${change}`);
      }
      expect(await inRoom(channelRoom(WS, "chan-1"))).toBe(2);
      await publish({ userId: user, change, projectIds: ["project-1"] });
      await settle();
      expect(await inRoom(channelRoom(WS, "chan-1"))).toBe(0);
      expect(await inRoom(channelRoom(WS, `chan-other-${change}`))).toBe(2);
      expect([a1.connected, a2.connected]).toEqual([true, true]);
    });
  }

  it("a workspace's status is told to every node once, and to nobody's sockets", async () => {
    const socket = await join(nodes[0]!, "member");
    statusSeen.length = 0;
    await publisher.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: WS, change: "workspace_status" }));
    await settle();
    expect(statusSeen).toEqual([WS, WS]);
    expect(socket.connected).toBe(true);
  });

  it("ignores another workspace's user, and malformed messages", async () => {
    const [a1] = await Promise.all([join(nodes[0]!, "stays")]);
    await publisher.publish(REALTIME_ACCESS_CHANNEL, "not json");
    await publisher.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: "other-ws", userId: "stays", change: "removed", projectIds: [] }));
    await publisher.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: WS, userId: "stays", change: "nonsense", projectIds: [] }));
    await settle();
    expect(a1.connected).toBe(true);
  });
});
