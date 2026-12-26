/** Redis goes away for a moment and comes back: the server stays up and hears again. */
import { randomUUID } from "node:crypto";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { createRedisClient } from "@repo/auth";
import { createTestDatabase, scripts, workspaces, type TestDatabase } from "@repo/db/testing";
import { LIVE_SCRIPT_CHANNEL, liveScriptReplyKey } from "@repo/shared";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createRealtimeServer } from "./index.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
let database: TestDatabase;
let server: ReturnType<typeof createRealtimeServer>;
const sockets = new Set<Socket>();
let down = false;
/** Stands between this server and Redis, so that its connections alone are cut. */
const proxy = createServer((client) => {
  if (down) return void client.destroy();
  const { hostname, port } = new URL(REDIS_URL);
  const upstream = connect(Number(port || 6379), hostname);
  for (const socket of [client, upstream]) {
    sockets.add(socket);
    socket.on("error", () => undefined).on("close", () => (client.destroy(), upstream.destroy(), sockets.delete(socket)));
  }
  client.pipe(upstream).pipe(client);
});

beforeAll(async () => {
  database = await createTestDatabase("realtime_redis");
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const through = new URL(REDIS_URL);
  through.hostname = "127.0.0.1";
  through.port = String((proxy.address() as AddressInfo).port);
  server = createRealtimeServer({
    databaseUrl: database.urls.runtime, redisUrl: through.toString(), authSecret: "realtime-redis-test-secret-0123456789abcdef",
    appUrl: "http://localhost:3000", baseUrl: "http://localhost:4000", rootDomain: "localhost",
  });
}, 120_000);
afterAll(async () => {
  await server?.close();
  proxy.close();
  await database?.drop();
});

it("logs the outage once per connection it cuts, dies of nothing, and answers when Redis is back", async () => {
  const [workspaceId, scriptId] = [randomUUID(), randomUUID()];
  await database.migrator.db.insert(workspaces).values({ id: workspaceId, name: "R", slug: "redis-r" });
  await database.migrator.db.insert(scripts).values({ id: scriptId, workspaceId, title: "R", plainText: "Still here" });
  const redis = createRedisClient(REDIS_URL);
  const waiting = redis.duplicate();
  const answers = async () => {
    const requestId = randomUUID();
    await redis.publish(LIVE_SCRIPT_CHANNEL, JSON.stringify({ requestId, scriptId, kind: "read", until: Date.now() + 1_000 }));
    const reply = await waiting.blpop(liveScriptReplyKey(requestId), 1);
    return reply !== null && reply[1].includes("Still here");
  };
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  try {
    await vi.waitFor(async () => expect(await answers()).toBe(true), { timeout: 10_000 });
    down = true;
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const said = log.mock.calls.map((call) => call.map(String).join(" "));
    expect(said.filter((line) => line.includes("Unhandled error event"))).toEqual([]);
    expect(said.some((line) => line.startsWith("[realtime] Redis"))).toBe(true);
    down = false;
    await vi.waitFor(async () => expect(await answers()).toBe(true), { timeout: 15_000 });
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", unhandled);
    log.mockRestore();
    redis.disconnect();
    waiting.disconnect();
  }
}, 40_000);
