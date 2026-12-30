/**
 * The whole way of a board change: a request to the API, as `app.ts` builds it, through Redis to
 * a socket of this server. Each end has its own tests; this one is that they are joined.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createAuth, createRedisClient } from "@repo/auth";
import { createTestDatabase, eq, projectMemberAssignments, projects, workspaces, type TestDatabase } from "@repo/db/testing";
import { CANVAS_EVENTS_CHANNEL, type AuthEmailPayload } from "@repo/shared";
import { io as connectSocket, type Socket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPerson, type Person } from "../test/people.js";
import { createRealtimeServer } from "./index.js";

const SECRET = "realtime-canvas-api-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const HOME = "http://localhost:3000";
const SLUG = "canvas-api";

/** What this test uses of the API, which is loaded as built: its types are not this package's. */
interface Api {
  inject(request: { method: "POST" | "DELETE"; url: string; headers: Record<string, string>; payload: object }): Promise<{ statusCode: number; body: string; json: () => unknown }>;
  ready(): PromiseLike<unknown>;
  close(): Promise<unknown>;
}

let database: TestDatabase;
let realtime: ReturnType<typeof createRealtimeServer>;
let api: Api;
let redis: ReturnType<typeof createRedisClient>;
let listener: ReturnType<typeof createRedisClient>;
const published: string[] = [];
const sockets: Socket[] = [];
const workspaceId = randomUUID();
const projectId = randomUUID();
const mailbox: AuthEmailPayload[] = [];
let owner: Person;
let stranger: Person;
let removed: Person;

beforeAll(async () => {
  database = await createTestDatabase("realtime_canvas_api");
  await database.migrator.db.insert(workspaces).values({ id: workspaceId, name: "Canvas API", slug: SLUG });
  await database.migrator.db.insert(projects).values({ id: projectId, workspaceId, name: "P" });
  const auth = createAuth({
    db: database.runtime.db,
    secret: SECRET,
    baseURL: "http://localhost:4000",
    appURL: HOME,
    rootDomain: "localhost",
    sendEmail: async (payload) => {
      mailbox.push(payload);
    },
  });
  const people = { database, mailbox, auth };
  owner = await createPerson(people, "owner", workspaceId, "agency_owner");
  stranger = await createPerson(people, "stranger", workspaceId, "editor");
  removed = await createPerson(people, "removed", workspaceId, "editor");
  await database.migrator.db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId, projectId, memberId: removed.memberId });

  redis = createRedisClient(REDIS_URL);
  listener = redis.duplicate();
  // The channel is every test file's on this Redis: only this workspace's messages are this one's.
  listener.on("message", (_channel, raw: string) => {
    if ((JSON.parse(raw) as { workspaceId?: string }).workspaceId === workspaceId) published.push(raw);
  });
  await listener.subscribe(CANVAS_EVENTS_CHANNEL);

  const { buildApiServer } = (await import("@repo/api/dist/app.js" as string)) as { buildApiServer: (deps: object) => Promise<Api> };
  api = await buildApiServer({
    db: database.runtime.db,
    auth,
    redis,
    domainConfig: { nodeEnv: "test", rootDomain: "localhost", appDomain: "localhost", apiDomain: "localhost", realtimeDomain: "localhost", appUrl: HOME, apiUrl: "http://localhost:4000" },
    sendEmail: async () => undefined,
  });
  await api.ready();
  // Nothing sweeps in a test's time: what takes a socket off the board is the send itself.
  realtime = createRealtimeServer({ databaseUrl: database.urls.runtime, redisUrl: REDIS_URL, authSecret: SECRET, appUrl: HOME, baseUrl: "http://localhost:4000", rootDomain: "localhost", canvasSweepMs: 600_000, statusSweepMs: 600_000 });
  await new Promise<void>((resolve) => realtime.httpServer.listen(0, "127.0.0.1", resolve));
}, 120_000);

afterAll(async () => {
  for (const socket of sockets) socket.close();
  await realtime?.close();
  await api?.close();
  await listener?.quit().catch(() => undefined);
  await redis?.quit().catch(() => undefined);
  await database?.drop();
});

/** A connection that keeps every event it is given, whatever its name. */
async function connect(who: Person) {
  const socket = connectSocket(`http://127.0.0.1:${(realtime.httpServer.address() as AddressInfo).port}`, {
    auth: { workspaceSlug: SLUG },
    extraHeaders: { cookie: who.cookie, origin: HOME },
    transports: ["websocket"],
    reconnection: false,
  });
  sockets.push(socket);
  const events: [string, unknown][] = [];
  socket.onAny((name: string, payload: unknown) => events.push([name, payload]));
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
  const of = (name: string) => events.filter(([event]) => event === name).map(([, payload]) => payload);
  return { of, events, join: () => socket.timeout(5_000).emitWithAck("canvas:join", projectId) };
}

const call = (method: "POST" | "DELETE", payload: object) =>
  api.inject({ method, url: `/api/v1/workspace/projects/${projectId}/canvas/items`, headers: { origin: HOME, "x-workspace-slug": SLUG, cookie: owner.cookie, "idempotency-key": randomUUID() }, payload });
const until = (check: () => void) => expect.poll(() => (check(), true), { timeout: 5_000, interval: 25 }).toBe(true);

describe("a change made through the API", () => {
  it("is published, and reaches who may watch the board and nobody else", async () => {
    const [watcher, refused, lost] = [await connect(owner), await connect(stranger), await connect(removed)];
    expect(await watcher.join()).toEqual({ ok: true });
    expect(await refused.join()).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await lost.join()).toEqual({ ok: true });
    // Removed with nothing to say so: only the send can find it out.
    await database.migrator.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.projectId, projectId));

    const added = await call("POST", { items: [{ kind: "note", noteText: "team secret", x: 0, y: 0, width: 320, height: 180 }] });
    expect(added.statusCode, added.body).toBe(201);
    const [itemId] = (added.json() as { items: { id: string }[] }).items.map((item) => item.id);
    await until(() => expect(watcher.of("canvas:changed")).toHaveLength(1));
    expect(watcher.of("canvas:changed")[0]).toEqual({ projectId, canvasId: expect.any(String), itemIds: [itemId], removedIds: [], shapeIds: [], removedShapeIds: [] });

    const gone = await call("DELETE", { ids: [itemId] });
    expect(gone.statusCode, gone.body).toBe(200);
    await until(() => expect(watcher.of("canvas:changed")).toHaveLength(2));
    expect(watcher.of("canvas:changed")[1]).toMatchObject({ itemIds: [], removedIds: [itemId] });
    expect(published.map((raw) => JSON.parse(raw).workspaceId)).toEqual([workspaceId, workspaceId]);
    expect(published.join()).not.toContain("team secret");

    await new Promise((resolve) => setTimeout(resolve, 200));
    // Neither was given a change or an id of a card; the removed one is told only that it closed.
    expect(refused.events.filter(([name]) => name.startsWith("canvas:"))).toEqual([]);
    expect(lost.of("canvas:changed")).toEqual([]);
    expect(lost.of("canvas:closed")).toEqual([{ projectId }]);
    for (const one of [refused, lost]) expect(JSON.stringify(one.events)).not.toContain(itemId!);
  });
});
