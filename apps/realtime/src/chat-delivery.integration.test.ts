/**
 * What an open socket is sent (CONVERSATIONS-PLAN §5B, ARCHITECTURE §6.3). Nothing here announces
 * a change of access on `realtime:access`: the check at delivery has to hold by itself.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createAuth, createRedisClient } from "@repo/auth";
import {
  channels,
  clientProjectAccess,
  clients,
  createTestDatabase,
  eq,
  projectMemberAssignments,
  projects,
  sessions,
  users,
  workspaceMembers,
  workspaces,
  type TestDatabase,
} from "@repo/db/testing";
import { CHAT_EVENTS_CHANNEL, NOTIFICATIONS_CHANNEL, WORKSPACE_EVENTS_CHANNEL, type AuthEmailPayload } from "@repo/shared";
import { io as connectSocket, type Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPerson, type Person } from "../test/people.js";
import { createRealtimeServer } from "./index.js";

const SECRET = "realtime-delivery-test-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const ORIGIN = "http://delivery-a.localhost:3000";
const ids = { workspace: randomUUID(), company: randomUUID(), project: randomUUID(), other: randomUUID(), team: randomUUID(), client: randomUUID(), all: randomUUID() };

let database: TestDatabase;
let server: ReturnType<typeof createRealtimeServer>;
let redis: ReturnType<typeof createRedisClient>;
let auth: ReturnType<typeof createAuth>;
const mailbox: AuthEmailPayload[] = [];
const disposables: Array<() => void> = [];
let owner: Person;
let editor: Person;
let client: Person;
let outsider: Person;

const serve = async (accessSweepMs: number) => {
  const made = createRealtimeServer({
    databaseUrl: database.urls.runtime,
    redisUrl: REDIS_URL,
    authSecret: SECRET,
    appUrl: "http://localhost:3000",
    baseUrl: "http://localhost:4000",
    rootDomain: "localhost",
    accessSweepMs,
  });
  await new Promise<void>((resolve) => made.httpServer.listen(0, "127.0.0.1", resolve));
  return made;
};

const join = async (role: "agency_owner" | "editor" | "scriptwriter" | "client_reviewer", name: string) => {
  const person = await createPerson({ database, mailbox, auth }, name, ids.workspace, role === "agency_owner" ? "agency_owner" : "editor");
  await database.migrator.db
    .update(workspaceMembers)
    .set({ role, clientId: role === "client_reviewer" ? ids.company : null })
    .where(eq(workspaceMembers.id, person.memberId));
  return person;
};

beforeAll(async () => {
  database = await createTestDatabase("realtime_delivery");
  const db = database.migrator.db;
  await db.insert(workspaces).values({ id: ids.workspace, name: "Delivery A", slug: "delivery-a" });
  await db.insert(clients).values({ id: ids.company, workspaceId: ids.workspace, name: "Acme" });
  await db.insert(projects).values([
    { id: ids.project, workspaceId: ids.workspace, name: "Film", clientId: ids.company },
    { id: ids.other, workspaceId: ids.workspace, name: "Other" },
  ]);
  await db.insert(channels).values([
    { id: ids.team, workspaceId: ids.workspace, kind: "project", name: "cutting", projectId: ids.project },
    { id: ids.client, workspaceId: ids.workspace, kind: "client", name: "with-client", projectId: ids.project, clientId: ids.company },
    { id: ids.all, workspaceId: ids.workspace, kind: "workspace", name: "everyone" },
  ]);
  auth = createAuth({
    db: database.runtime.db,
    secret: SECRET,
    baseURL: "http://localhost:4000",
    appURL: "http://localhost:3000",
    rootDomain: "localhost",
    sendEmail: async (payload) => {
      mailbox.push(payload);
    },
  });
  server = await serve(600_000);
  redis = createRedisClient(REDIS_URL);
}, 120_000);

beforeEach(async () => {
  owner = await join("agency_owner", "owner");
  editor = await join("editor", "editor");
  outsider = await join("scriptwriter", "outsider");
  client = await join("client_reviewer", "client");
  const db = database.migrator.db;
  await db.insert(projectMemberAssignments).values({ id: randomUUID(), workspaceId: ids.workspace, projectId: ids.project, memberId: editor.memberId });
  await db.insert(clientProjectAccess).values({ id: randomUUID(), workspaceId: ids.workspace, clientId: ids.company, memberId: client.memberId, projectId: ids.project });
});
afterEach(async () => {
  for (const dispose of disposables.splice(0)) dispose();
  await database.migrator.db.update(projects).set({ status: "active", clientId: ids.company }).where(eq(projects.id, ids.project));
});
afterAll(async () => {
  await server?.close();
  await redis?.quit();
  await database?.drop();
});

type Payload = { messageId?: string; message?: unknown; queryKeys?: unknown[][] };
type Frame = [string, Payload];
const until = async (ready: () => boolean, what: string) => {
  for (let tries = 0; !ready(); tries++) {
    if (tries > 500) throw new Error(`${what} did not happen`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

async function open(person: Person, on = server) {
  const socket: Socket = connectSocket(`http://127.0.0.1:${(on.httpServer.address() as AddressInfo).port}`, {
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
    auth: { workspaceSlug: "delivery-a" },
    extraHeaders: { cookie: person.cookie, origin: ORIGIN },
  });
  disposables.push(() => socket.disconnect());
  const frames: Frame[] = [];
  socket.onAny((name: string, payload: Payload) => frames.push([name, payload]));
  const answer = await new Promise<string>((resolve) => {
    socket.on("connect", () => resolve("connected"));
    socket.on("connect_error", (error) => resolve(error.message));
  });
  return {
    socket,
    frames,
    answer,
    join: (channelId: string) => socket.timeout(5_000).emitWithAck("channel:join", channelId) as Promise<{ ok: boolean }>,
    of: (name: string) => frames.filter(([event]) => event === name).map(([, payload]) => payload),
  };
}
type Open = Awaited<ReturnType<typeof open>>;

const publish = (channelId: string, messageId: string) =>
  redis.publish(
    CHAT_EVENTS_CHANNEL,
    JSON.stringify({ type: "message.created", workspaceId: ids.workspace, channelId, messageId, seq: 1, message: { body: `words of ${messageId}` } }),
  );
const got = (who: Open, messageId: string) => who.of("chat:event").some((event) => event.messageId === messageId);
/** Publishes, and waits until `witness` has it: by then every socket of the room was judged. */
const delivered = async (channelId: string, witness: Open) => {
  const messageId = randomUUID();
  await publish(channelId, messageId);
  await until(() => got(witness, messageId), "the delivery to the owner");
  // One turn more for frames sent in the same pass to be read.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return messageId;
};
const inRoom = async (person: Person, channelId: string) => {
  const socket = await open(person);
  expect(socket.answer).toBe("connected");
  expect(await socket.join(channelId), channelId).toMatchObject({ ok: true });
  return socket;
};

describe("a channel's room", () => {
  it("gives a client their channel, as ids alone, and no other", async () => {
    const theirs = await inRoom(client, ids.client);
    const witness = await inRoom(owner, ids.client);
    for (const channelId of [ids.team, ids.all]) expect(await theirs.join(channelId)).toMatchObject({ ok: false });
    expect(await (await open(outsider)).join(ids.team)).toMatchObject({ ok: false });
    const messageId = await delivered(ids.client, witness);
    expect(theirs.of("chat:event")).toEqual([{ type: "message.created", workspaceId: ids.workspace, channelId: ids.client, messageId, seq: 1 }]);
    expect(JSON.stringify(theirs.frames)).not.toContain("words of");
    expect(witness.of("chat:event")[0]!.message).toEqual({ body: `words of ${messageId}` });
  });

  const db = () => database.migrator.db;
  it.each<[string, () => Person, () => string, () => Promise<unknown>]>([
    ["is removed", () => editor, () => ids.team, () => db().delete(workspaceMembers).where(eq(workspaceMembers.id, editor.memberId))],
    ["is made another role", () => editor, () => ids.all, () => db().update(workspaceMembers).set({ role: "scriptwriter" }).where(eq(workspaceMembers.id, editor.memberId))],
    ["is taken off the project", () => editor, () => ids.team, () => db().delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, editor.memberId))],
    ["loses the client grant", () => client, () => ids.client, () => db().delete(clientProjectAccess).where(eq(clientProjectAccess.memberId, client.memberId))],
    ["sees the project archived", () => editor, () => ids.team, () => db().update(projects).set({ status: "archived" }).where(eq(projects.id, ids.project))],
    ["has the session revoked, the cookie still cached", () => editor, () => ids.team, () => db().delete(sessions).where(eq(sessions.userId, editor.userId))],
    ["is deleted", () => editor, () => ids.team, () => db().update(users).set({ deletedAt: new Date() }).where(eq(users.id, editor.userId))],
  ])("sends nothing more to one who %s", async (_label, who, channel, change) => {
    const victim = await inRoom(who(), channel());
    const witness = await inRoom(owner, channel());
    const before = await delivered(channel(), witness);
    expect(got(victim, before)).toBe(true);
    await change();
    // An archived project sends to nobody, so the witness is in the workspace's room.
    const archived = _label.includes("archived");
    const standing = archived ? await inRoom(owner, ids.all) : witness;
    const after = randomUUID();
    await publish(channel(), after);
    await delivered(archived ? ids.all : channel(), standing);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(got(victim, after)).toBe(false);
  });

  it("decides a delivery and a removal by which committed first", async () => {
    const victim = await inRoom(editor, ids.team);
    const witness = await inRoom(owner, ids.team);
    const held = await database.migrator.pool.connect();
    try {
      await held.query("BEGIN");
      await held.query("DELETE FROM project_member_assignments WHERE member_id = $1", [editor.memberId]);
      // Sent while the removal holds its rows and has not committed.
      const during = await delivered(ids.team, witness);
      expect(got(victim, during)).toBe(true);
      await held.query("COMMIT");
    } finally {
      await held.query("ROLLBACK");
      held.release();
    }
    const after = await delivered(ids.team, witness);
    expect(got(victim, after)).toBe(false);
  });

  it("refuses a handshake on a revoked session whose cookie is still believed", async () => {
    expect(editor.cookie).toContain("session_data=");
    await database.migrator.db.delete(sessions).where(eq(sessions.userId, editor.userId));
    expect((await open(editor)).answer).toBe("UNAUTHORIZED");
  });

  it("puts out a revoked session that nothing is sent to", async () => {
    const swept = await serve(100);
    try {
      const socket = await open(editor, swept);
      expect(socket.answer).toBe("connected");
      await database.migrator.db.delete(sessions).where(eq(sessions.userId, editor.userId));
      await until(() => socket.socket.disconnected, "the sweep");
    } finally {
      await swept.close();
    }
  });
});

describe("a chat notice", () => {
  const notice = (userId: string, channelId: string, body: string) =>
    redis.publish(
      NOTIFICATIONS_CHANNEL,
      JSON.stringify({ workspaceId: ids.workspace, userId, channelId, notification: { id: randomUUID(), type: "mention", title: `pm mentioned you: ${body}`, body, linkUrl: `/chat?channelId=${channelId}`, isRead: false, createdAt: new Date().toISOString() } }),
    );

  it("does not reach one who has lost the channel and is still a member", async () => {
    const victim = await open(editor);
    const witness = await open(owner);
    await notice(editor.userId, ids.team, "before");
    await until(() => victim.of("notification:new").length === 1, "the notice while assigned");
    await database.migrator.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, editor.memberId));
    await notice(editor.userId, ids.team, "after the removal");
    await notice(owner.userId, ids.team, "for the owner");
    await until(() => witness.of("notification:new").length === 1, "the owner's notice");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(victim.of("notification:new")).toHaveLength(1);
    expect(victim.socket.connected).toBe(true);
  });

  it("tells a client that something came, and none of its words", async () => {
    const theirs = await open(client);
    await notice(client.userId, ids.client, "words of the client channel");
    await until(() => theirs.of("notification:new").length === 1, "the client's notice");
    expect(JSON.stringify(theirs.frames)).not.toContain("words of");
    expect(theirs.of("notification:new")[0]).toMatchObject({ type: "mention", linkUrl: `/chat?channelId=${ids.client}` });
  });
});

describe("a project moved to another company", () => {
  it("sends the other company nothing of the first one's channel", async () => {
    const db = database.migrator.db;
    const company = randomUUID();
    await db.insert(clients).values({ id: company, workspaceId: ids.workspace, name: "Beta" });
    const theirs = await join("client_reviewer", "client");
    await db.update(workspaceMembers).set({ clientId: company }).where(eq(workspaceMembers.id, theirs.memberId));
    const first = await inRoom(client, ids.client);
    const witness = await inRoom(owner, ids.client);
    await db.update(projects).set({ clientId: company }).where(eq(projects.id, ids.project));
    await db.insert(clientProjectAccess).values({ id: randomUUID(), workspaceId: ids.workspace, clientId: company, memberId: theirs.memberId, projectId: ids.project });
    const second = await open(theirs);
    expect(await second.join(ids.client)).toMatchObject({ ok: false });
    const messageId = await delivered(ids.client, witness);
    await redis.publish(
      NOTIFICATIONS_CHANNEL,
      JSON.stringify({ workspaceId: ids.workspace, userId: theirs.userId, channelId: ids.client, notification: { id: randomUUID(), type: "mention", title: "t", body: "b", linkUrl: null, isRead: false, createdAt: new Date().toISOString() } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(second.of("chat:event")).toEqual([]);
    expect(second.of("notification:new")).toEqual([]);
    expect(got(first, messageId)).toBe(false);
  });
});

describe("the sweep, on a socket nothing is sent to", () => {
  it("takes it out of the one room it lost, and puts it out when it is removed", async () => {
    const swept = await serve(100);
    try {
      const socket = await open(editor, swept);
      for (const channelId of [ids.team, ids.all]) expect(await socket.join(channelId)).toMatchObject({ ok: true });
      const rooms = () => [...(swept.io.sockets.sockets.get(socket.socket.id!)?.rooms ?? [])].filter((room) => room.includes(":channel:")).sort();
      const both = [`ws:${ids.workspace}:channel:${ids.team}`, `ws:${ids.workspace}:channel:${ids.all}`].sort();
      // Settled: several sweeps have passed and nothing moved.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(rooms()).toEqual(both);
      await database.migrator.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, editor.memberId));
      await until(() => rooms().length === 1, "the sweep of the room");
      expect(rooms()).toEqual([`ws:${ids.workspace}:channel:${ids.all}`]);
      expect(socket.socket.connected).toBe(true);
      await database.migrator.db.delete(workspaceMembers).where(eq(workspaceMembers.id, editor.memberId));
      await until(() => socket.socket.disconnected, "the sweep of the socket");
    } finally {
      await swept.close();
    }
  });
});

describe("two nodes", () => {
  it("carry typing and a refresh from one to the readers on the other, and to no client", async () => {
    const second = await serve(600_000);
    try {
      const witness = await inRoom(owner, ids.client);
      const theirs = await inRoom(client, ids.client);
      const typist = await open(editor, second);
      expect(await typist.join(ids.client)).toMatchObject({ ok: true });
      typist.socket.emit("chat:typing", { channelId: ids.client, isTyping: true });
      typist.socket.emit("chat:refresh", { channelId: ids.client });
      await until(() => witness.of("chat:typing").length > 0 && theirs.of("chat:refresh").length > 0, "the other node's signals");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(theirs.of("chat:typing")).toEqual([]);
      expect(typist.of("chat:typing")).toEqual([]);
      expect(typist.of("chat:refresh")).toEqual([]);
    } finally {
      await second.close();
    }
  });
});

describe("presence, typing and notices", () => {
  it("tell a client neither who is online nor who is typing", async () => {
    const theirs = await inRoom(client, ids.client);
    const witness = await inRoom(owner, ids.client);
    const typist = await inRoom(editor, ids.client);
    typist.socket.emit("chat:typing", { channelId: ids.client, isTyping: true });
    await until(() => witness.of("chat:typing").length > 0, "the typing notice");
    await delivered(ids.client, witness);
    expect(theirs.of("chat:typing")).toEqual([]);
    expect(theirs.of("presence:update")).toEqual([]);
    expect(witness.of("presence:update").length).toBeGreaterThan(0);
  });

  it("send a notification to nobody whose session is revoked", async () => {
    const victim = await open(editor);
    const witness = await open(owner);
    await database.migrator.db.delete(sessions).where(eq(sessions.userId, editor.userId));
    const notify = (userId: string) =>
      redis.publish(
        NOTIFICATIONS_CHANNEL,
        JSON.stringify({ workspaceId: ids.workspace, userId, notification: { id: "n", type: "mention", title: "t", body: "b", linkUrl: null, isRead: false, createdAt: new Date().toISOString() } }),
      );
    await notify(editor.userId);
    await notify(owner.userId);
    await until(() => witness.of("notification:new").length > 0, "the owner's notice");
    await until(() => victim.socket.disconnected, "the revoked socket to close");
    expect(victim.of("notification:new")).toEqual([]);
  });
});

describe("the workspace-wide broadcast", () => {
  const changed = (projectIds: string[]) => redis.publish(WORKSPACE_EVENTS_CHANNEL, JSON.stringify({ workspaceId: ids.workspace, projectIds, resource: "tasks" }));

  it("tells each of the team only of their projects, and a client nothing", async () => {
    const [boss, assigned, other, theirs] = [await open(owner), await open(editor), await open(outsider), await open(client)];
    await changed([ids.project, ids.other]);
    await changed([]);
    await until(() => boss.of("workspace:invalidate").length === 2, "both notices to the owner");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const keys = boss.of("workspace:invalidate")[0]!.queryKeys!;
    expect(keys[0]).toEqual(["tasks"]);
    expect(keys.slice(1).map((key) => key[1]).sort()).toEqual([ids.project, ids.other].sort());
    expect(assigned.of("workspace:invalidate")).toEqual([{ queryKeys: [["tasks"], ["projects", ids.project]] }]);
    expect(other.of("workspace:invalidate")).toEqual([]);
    expect(theirs.of("workspace:invalidate")).toEqual([]);
  });
});
