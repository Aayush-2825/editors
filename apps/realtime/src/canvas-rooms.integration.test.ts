/** Who may watch a project's board live, and what they are sent (CANVAS-MODE-PLAN §11). */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createAuth, createRedisClient } from "@repo/auth";
import {
  and,
  createTestDatabase,
  eq,
  projectMemberAssignments,
  projects,
  sessions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  tasks,
  type TestDatabase,
} from "@repo/db/testing";
import { CANVAS_EVENTS_CHANNEL, REALTIME_ACCESS_CHANNEL, type AuthEmailPayload } from "@repo/shared";
import { io as connectSocket, type Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPerson, type Person } from "../test/people.js";
import { createRealtimeServer } from "./index.js";

const SECRET = "realtime-canvas-test-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const HOME = "http://localhost:3000";

let database: TestDatabase;
/** Never sweeps in a test's time, so only what is sent or published moves it. */
let server: ReturnType<typeof createRealtimeServer>;
/** Looks again at its rooms all the time. */
let sweeping: ReturnType<typeof createRealtimeServer>;
let publisher: ReturnType<typeof createRedisClient>;
let auth: ReturnType<typeof createAuth>;
const mailbox: AuthEmailPayload[] = [];
const disposables: Array<() => void> = [];
const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();
let owner: Person;

beforeAll(async () => {
  database = await createTestDatabase("realtime_canvas");
  await database.migrator.db.insert(workspaces).values([
    { id: workspaceId, name: "Canvas A", slug: "canvas-a" },
    { id: otherWorkspaceId, name: "Canvas B", slug: "canvas-b" },
  ]);
  auth = createAuth({
    db: database.runtime.db,
    secret: SECRET,
    baseURL: "http://localhost:4000",
    appURL: HOME,
    rootDomain: "localhost",
    sendEmail: async (payload) => {
      mailbox.push(payload);
    },
  });
  const options = { databaseUrl: database.urls.runtime, redisUrl: REDIS_URL, authSecret: SECRET, appUrl: HOME, baseUrl: "http://localhost:4000", rootDomain: "localhost" };
  server = createRealtimeServer({ ...options, canvasSweepMs: 600_000, statusSweepMs: 600_000 });
  sweeping = createRealtimeServer({ ...options, canvasSweepMs: 100 });
  for (const each of [server, sweeping]) await new Promise<void>((resolve) => each.httpServer.listen(0, "127.0.0.1", resolve));
  publisher = createRedisClient(REDIS_URL);
  owner = await person("owner", "agency_owner");
}, 120_000);
afterEach(() => {
  for (const dispose of disposables.splice(0)) dispose();
});
afterAll(async () => {
  await publisher?.quit().catch(() => undefined);
  await server?.close();
  await sweeping?.close();
  await database?.drop();
});

const person = (name: string, role: Parameters<typeof createPerson>[3]) => createPerson({ database, mailbox, auth }, name, workspaceId, role);

async function project(assigned: readonly Person[] = []) {
  const id = randomUUID();
  await database.migrator.db.insert(projects).values({ id, workspaceId, name: "P" });
  for (const who of assigned) await database.migrator.db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId, projectId: id, memberId: who.memberId });
  return id;
}

interface Watcher {
  readonly socket: Socket;
  readonly changes: unknown[];
  readonly closed: unknown[];
  readonly presence: { projectId: string; people: { userId: string; name: string }[] }[];
  readonly join: (projectId: unknown) => Promise<{ ok: boolean; code?: string }>;
}

async function connect(who: Pick<Person, "cookie">, on = server, origin = HOME, slug = "canvas-a"): Promise<Watcher> {
  const port = (on.httpServer.address() as AddressInfo).port;
  const socket = connectSocket(`http://127.0.0.1:${port}`, { auth: { workspaceSlug: slug }, extraHeaders: { cookie: who.cookie, origin }, transports: ["websocket"], reconnection: false });
  disposables.push(() => socket.close());
  const changes: unknown[] = [];
  const closed: unknown[] = [];
  const presence: Watcher["presence"] = [];
  socket.on("canvas:changed", (event: unknown) => changes.push(event));
  socket.on("canvas:closed", (event: unknown) => closed.push(event));
  socket.on("canvas:presence", (event: Watcher["presence"][number]) => presence.push(event));
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
  return { socket, changes, closed, presence, join: (projectId) => socket.timeout(5_000).emitWithAck("canvas:join", projectId) };
}

async function watching(who: Person, projectId: string, on = server) {
  const watcher = await connect(who, on);
  expect(await watcher.join(projectId)).toEqual({ ok: true });
  return watcher;
}

const changeOf = (projectId: string) => ({ projectId, canvasId: randomUUID(), itemIds: [randomUUID()], removedIds: [randomUUID()], shapeIds: [randomUUID()], removedShapeIds: [randomUUID()] });
/** Publishes as the API does, with things no watcher is to be sent. */
const announce = (change: ReturnType<typeof changeOf>, workspace = workspaceId) =>
  publisher.publish(CANVAS_EVENTS_CHANNEL, JSON.stringify({ workspaceId: workspace, ...change, noteText: "team secret", items: [{ x: 1 }] }));
const eventually = (check: () => void) => expect.poll(() => (check(), true), { timeout: 5_000, interval: 25 }).toBe(true);
/** Sends a change and waits for `witness` to have it, so that what another was not sent is known not to be coming. */
async function sent(projectId: string, witness: Watcher) {
  const change = changeOf(projectId);
  await announce(change);
  await eventually(() => expect(witness.changes).toContainEqual(change));
  // Every socket of the room is written in one pass; this lets the last write arrive.
  await new Promise((resolve) => setTimeout(resolve, 200));
  return change;
}

describe("who may watch a board", () => {
  it("sends staff of the project the ids that changed, and nothing else", async () => {
    const editor = await person("watcher", "editor");
    const id = await project([editor]);
    const elsewhere = await project([editor]);
    const [mine, theirs] = [await watching(editor, id), await watching(owner, id)];
    const other = await watching(owner, elsewhere);
    const change = await sent(id, theirs);
    expect(mine.changes).toEqual([change]);
    expect(other.changes).toEqual([]);
    // Nor does another workspace's message about the same ids reach them.
    await announce(changeOf(id), otherWorkspaceId);
    await sent(id, theirs);
    expect(mine.changes).toHaveLength(2);
  });

  it("refuses whoever may not see the board, with one answer", async () => {
    const stranger = await person("unassigned", "editor");
    const taskOnly = await person("task-only", "scriptwriter");
    const id = await project();
    const statusId = randomUUID();
    await database.migrator.db.insert(workflowStatuses).values({ id: statusId, workspaceId, label: "s", systemCategory: "in_progress", position: 1 });
    await database.migrator.db.insert(tasks).values({ id: randomUUID(), workspaceId, projectId: id, statusId, title: "T", position: "a0", assigneeId: taskOnly.userId });
    const [abroad] = [randomUUID()];
    await database.migrator.db.insert(projects).values({ id: abroad, workspaceId: otherWorkspaceId, name: "B" });
    const witness = await watching(owner, id);
    const refused = [await connect(stranger), await connect(taskOnly)];
    for (const watcher of refused) expect(await watcher.join(id)).toEqual({ ok: false, code: "FORBIDDEN" });
    const asOwner = await connect(owner);
    for (const nothing of [abroad, randomUUID(), "", 7, { id }]) expect(await asOwner.join(nothing)).toEqual({ ok: false, code: "FORBIDDEN" });
    await sent(id, witness);
    expect(refused.map((watcher) => watcher.changes)).toEqual([[], []]);
  });

  it("lets no client onto a board, and nobody signed out or of a foreign page connect", async () => {
    // A client may connect for their chat; the board is not for them.
    const client = await person("client", "client_reviewer");
    const id = await project();
    const witness = await watching(owner, id);
    const theirs = await connect(client);
    expect(await theirs.join(id)).toEqual({ ok: false, code: "FORBIDDEN" });
    await sent(id, witness);
    expect(theirs.changes).toEqual([]);
    await expect(connect({ cookie: "" })).rejects.toThrow("UNAUTHORIZED");
    await expect(connect(owner, server, "https://evil.example")).rejects.toThrow();
  });

  it("names the people on the board to each other, once each, and drops who leaves", async () => {
    const editor = await person("present", "editor");
    const id = await project([editor]);
    const first = await watching(owner, id);
    const second = await watching(editor, id);
    const tab = await watching(editor, id);
    const names = () => first.presence.at(-1)?.people.map((each) => each.userId).sort();
    await eventually(() => expect(names()).toEqual([owner.userId, editor.userId].sort()));
    tab.socket.emit("canvas:leave", id);
    second.socket.close();
    await eventually(() => expect(names()).toEqual([owner.userId]));
    expect(first.presence.at(-1)).toMatchObject({ projectId: id });
  });
});

describe("what a socket may send", () => {
  it("survives an acknowledgement that is not one, on a board and on a chat channel", async () => {
    const client = await person("hostile", "client_reviewer");
    const id = await project();
    const theirs = await connect(client);
    // What is passed as the acknowledgement is whatever was sent.
    theirs.socket.emit("canvas:join", 7, "x");
    theirs.socket.emit("canvas:join", id, "x");
    theirs.socket.emit("channel:join", randomUUID(), "x");
    theirs.socket.emit("canvas:leave", 7);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await theirs.join(id)).toEqual({ ok: false, code: "FORBIDDEN" });
    await watching(owner, id);
  });

  it("takes a leave sent while the join is still being asked about", async () => {
    const editor = await person("hasty", "editor");
    const id = await project([editor]);
    const witness = await watching(owner, id);
    const mine = await connect(editor);
    const joined = mine.join(id);
    mine.socket.emit("canvas:leave", id);
    expect(await joined).toEqual({ ok: true });
    await sent(id, witness);
    expect(mine.changes).toEqual([]);
    expect(witness.presence.at(-1)?.people.map((each) => each.userId)).toEqual([owner.userId]);
  });

  it("keeps a watcher it could not ask about, and sends them nothing meanwhile", async () => {
    const editor = await person("unlucky", "editor");
    const id = await project([editor]);
    const mine = await watching(editor, id);
    const { pool } = database.migrator;
    await pool.query("REVOKE SELECT ON projects FROM app_runtime");
    try {
      await announce(changeOf(id));
      await new Promise((resolve) => setTimeout(resolve, 500));
    } finally {
      await pool.query("GRANT SELECT ON projects TO app_runtime");
    }
    expect([mine.changes, mine.closed]).toEqual([[], []]);
    await sent(id, mine);
  });
});

describe("losing the board while watching it", () => {
  it("closes the room at once when the assignment is removed", async () => {
    const editor = await person("removed", "editor");
    const id = await project([editor]);
    const witness = await watching(owner, id);
    const mine = await watching(editor, id);
    await database.migrator.db.delete(projectMemberAssignments).where(and(eq(projectMemberAssignments.projectId, id), eq(projectMemberAssignments.memberId, editor.memberId)));
    await publisher.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId, userId: editor.userId, change: "assignment_removed", projectIds: [id] }));
    await eventually(() => expect(mine.closed).toEqual([{ projectId: id }]));
    await sent(id, witness);
    expect(mine.changes).toEqual([]);
    expect(mine.socket.connected).toBe(true);
  });

  it("sends nothing after the removal commits, even when its message is lost", async () => {
    const editor = await person("unheard", "editor");
    const id = await project([editor]);
    const witness = await watching(owner, id);
    const mine = await watching(editor, id);
    await database.migrator.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.projectId, id));
    await sent(id, witness);
    expect(mine.changes).toEqual([]);
    expect(mine.closed).toEqual([{ projectId: id }]);
  });

  it("names nobody to one who has lost the board, before any sweep", async () => {
    const editor = await person("signed-out", "editor");
    const id = await project([editor]);
    const mine = await watching(editor, id);
    await eventually(() => expect(mine.presence).toHaveLength(1));
    await database.migrator.db.delete(sessions).where(eq(sessions.userId, editor.userId));
    const later = await watching(owner, id);
    await eventually(() => expect(later.presence.at(-1)?.people.map((each) => each.userId)).toEqual([owner.userId]));
    await eventually(() => expect(mine.socket.connected).toBe(false));
    expect(mine.presence).toHaveLength(1);
  });

  it.each([
    ["their role changes", (who: Person) => database.migrator.db.update(workspaceMembers).set({ role: "scriptwriter" }).where(eq(workspaceMembers.id, who.memberId))],
    ["their session is revoked", (who: Person) => database.migrator.db.delete(sessions).where(eq(sessions.userId, who.userId))],
  ])("puts a socket out before the next change when %s", async (_name, lose) => {
    const editor = await person("downgraded", "editor");
    const id = await project([editor]);
    const witness = await watching(owner, id);
    const mine = await watching(editor, id);
    await lose(editor);
    await sent(id, witness);
    expect(mine.changes).toEqual([]);
    await eventually(() => expect(mine.socket.connected).toBe(false));
  });

  it.each([
    ["the project is archived", async (id: string) => database.migrator.db.update(projects).set({ status: "archived" }).where(eq(projects.id, id)), "closed"],
    ["their session is revoked", async (_id: string, who: Person) => database.migrator.db.delete(sessions).where(eq(sessions.userId, who.userId)), "gone"],
  ] as const)("notices on its own, with nothing changing on the board, when %s", async (_name, lose, then) => {
    const editor = await person("quiet", "editor");
    const id = await project([editor]);
    const mine = await watching(editor, id, sweeping);
    await lose(id, editor);
    await eventually(() => expect(then === "closed" ? mine.closed : mine.socket.connected).toEqual(then === "closed" ? [{ projectId: id }] : false));
    if (then === "closed") expect(await mine.join(id)).toEqual({ ok: false, code: "FORBIDDEN" });
  });
});
