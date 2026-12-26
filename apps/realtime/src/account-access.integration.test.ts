/**
 * An account that was deleted, or left the workspace, has no chat and no scripts: not with a
 * session cookie that is still good for five minutes, and not on a connection already open.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { createAuth, createRedisClient } from "@repo/auth";
import { anonymizeUserPii, createTestDatabase, eq, scripts, users, workspaceMembers, workspaces, type TestDatabase } from "@repo/db/testing";
import { REALTIME_ACCESS_CHANNEL, type AuthEmailPayload } from "@repo/shared";
import { io as connectSocket, type Socket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { createPerson, type Person } from "../test/people.js";
import { createRealtimeServer } from "./index.js";

const SECRET = "realtime-access-test-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const ORIGIN = "http://access-a.localhost:3000";
const ids = { workspace: randomUUID(), script: randomUUID() };

let database: TestDatabase;
let server: ReturnType<typeof createRealtimeServer>;
let redis: ReturnType<typeof createRedisClient>;
let auth: ReturnType<typeof createAuth>;
let address = "";
/** Runs between the handshake's own check and the connection. */
let gate: (() => Promise<void>) | null = null;
/** Somebody new for every test, since each of them loses the account. */
let person: Person;
/** Stays in the workspace throughout. */
let owner: Person;
const mailbox: AuthEmailPayload[] = [];
const disposables: Array<() => void> = [];

beforeAll(async () => {
  database = await createTestDatabase("realtime_access");
  await database.migrator.db.insert(workspaces).values({ id: ids.workspace, name: "Access A", slug: "access-a" });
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
  owner = await createPerson({ database, mailbox, auth }, "owner", ids.workspace, "agency_owner");
  await database.migrator.db
    .insert(scripts)
    .values({ id: ids.script, workspaceId: ids.workspace, title: "Pilot", visibility: "workspace", createdByUserId: owner.userId });
  server = createRealtimeServer({
    databaseUrl: database.urls.runtime,
    redisUrl: REDIS_URL,
    authSecret: SECRET,
    appUrl: "http://localhost:3000",
    baseUrl: "http://localhost:4000",
    rootDomain: "localhost",
  });
  server.io.use((_socket, next) => void (gate?.() ?? Promise.resolve()).then(() => next()));
  await new Promise<void>((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
  address = `127.0.0.1:${(server.httpServer.address() as AddressInfo).port}`;
  redis = createRedisClient(REDIS_URL);
}, 120_000);
beforeEach(async () => {
  person = await createPerson({ database, mailbox, auth }, "writer", ids.workspace, "scriptwriter");
});
afterEach(() => {
  gate = null;
  for (const dispose of disposables.splice(0)) dispose();
});
afterAll(async () => {
  await server?.close();
  await redis?.quit();
  await database?.drop();
});

const within = <T>(promise: Promise<T>, what: string, ms = 5_000) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms))]);

function openChat({ cookie }: Person) {
  const socket: Socket = connectSocket(`http://${address}`, {
    forceNew: true,
    reconnection: false,
    transports: ["websocket"],
    auth: { workspaceSlug: "access-a" },
    extraHeaders: { cookie, origin: ORIGIN },
  });
  disposables.push(() => socket.disconnect());
  const answer = new Promise<string>((resolve) => {
    socket.on("connect", () => resolve("connected"));
    socket.on("connect_error", (error) => resolve(error.message));
  });
  const closed = new Promise<string>((resolve) => socket.on("disconnect", (reason) => resolve(reason)));
  return { answer: within(answer, "an answer to the chat handshake"), closed };
}

function openScript({ cookie }: Person) {
  const doc = new Y.Doc();
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: `ws://${address}/yjs`,
    WebSocketPolyfill: class extends WebSocket {
      constructor(to: string | URL, protocols?: string | string[]) {
        super(to, protocols, { headers: { cookie, origin: ORIGIN } });
      }
    },
  });
  let onAnswer!: (answer: string) => void;
  let onClosed!: (reason: string | undefined) => void;
  let onRefused!: (reason: string) => void;
  const answer = new Promise<string>((resolve) => (onAnswer = resolve));
  const closed = new Promise<string | undefined>((resolve) => (onClosed = resolve));
  /** The editor connects again by itself after it is closed; this is the server turning that away. */
  const refused = new Promise<string>((resolve) => (onRefused = resolve));
  const provider = new HocuspocusProvider({
    websocketProvider,
    name: `script:${ids.script}`,
    document: doc,
    token: "cookie",
    onSynced: () => onAnswer("connected"),
    onAuthenticationFailed: ({ reason }) => {
      onAnswer(reason);
      onRefused(reason);
    },
    onClose: ({ event }) => onClosed(event?.reason),
  });
  provider.attach();
  disposables.push(() => {
    provider.destroy();
    websocketProvider.destroy();
  });
  return { doc, answer: within(answer, "an answer to the script handshake"), closed, refused };
}

const markDeleted = () => database.migrator.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, person.userId));
/** What the API says after it deleted an account or removed a member. */
const announceRemoval = ({ userId }: Person = person) =>
  redis.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: ids.workspace, userId, change: "removed", projectIds: [] }));

describe("a deleted account", () => {
  it.each([
    ["with its session and its membership still there", markDeleted],
    ["deleted as the API does it, with only the cached cookie left", () => anonymizeUserPii(database.migrator.db, person.userId)],
  ])("opens neither the chat nor a script, %s", async (_label, remove) => {
    // The cookie carries a copy of the session that is not looked up for five minutes.
    expect(person.cookie).toContain("session_data=");
    expect(await openChat(person).answer).toBe("connected");
    expect(await openScript(person).answer).toBe("connected");
    await remove();
    expect(await openChat(person).answer).toBe("FORBIDDEN");
    expect(await openScript(person).answer).toBe("permission-denied");
  });

  it("is taken off the chat and the script it has open, and nothing it types afterwards is kept", async () => {
    // Keeps the script open on the server, so what is looked at in the end is the script and not nothing.
    const reader = openScript(owner);
    expect(await reader.answer).toBe("connected");
    const [chat, script] = [openChat(person), openScript(person)];
    expect([await chat.answer, await script.answer]).toEqual(["connected", "connected"]);
    await markDeleted();
    await announceRemoval();
    expect(await within(chat.closed, "the chat to close")).toBe("io server disconnect");
    expect(await within(script.closed, "the script to close")).toBe("FORBIDDEN");
    script.doc.getText("content").insert(0, "AFTER-DELETION");
    // What was typed can only arrive with the next connection, and that one is turned away.
    expect(await within(script.refused, "the script to be refused when it connects again", 10_000)).toBe("permission-denied");
    const live = server.hocuspocus.documents.get(`script:${ids.script}`);
    expect(live, "the script the owner has open").toBeDefined();
    expect(live!.getText("content").toString()).not.toContain("AFTER-DELETION");
  });

  it("that was let in just before the deletion and connected just after it is put out again", async () => {
    let letIn!: () => void;
    let arrived!: () => void;
    const waiting = new Promise<void>((resolve) => (arrived = resolve));
    const bystander = openChat(owner);
    expect(await bystander.answer).toBe("connected");
    gate = () => new Promise<void>((resolve) => ((letIn = resolve), arrived()));
    const chat = openChat(person);
    await within(waiting, "the handshake to pass");
    // Nobody is connected yet, so this finds nobody to put out, and it is not said again.
    await markDeleted();
    await announceRemoval();
    // The server takes announcements in turn: once this one has put somebody out, the one before it is over.
    await announceRemoval(owner);
    expect(await within(bystander.closed, "the bystander's chat to close")).toBe("io server disconnect");
    letIn();
    expect(await within(chat.closed, "the chat to close")).toBe("io server disconnect");
  });
});

describe("a membership that ended", () => {
  it("closes the chat and the script that are open, and neither opens again", async () => {
    const [chat, script] = [openChat(person), openScript(person)];
    expect([await chat.answer, await script.answer]).toEqual(["connected", "connected"]);
    await database.migrator.db.delete(workspaceMembers).where(eq(workspaceMembers.id, person.memberId));
    await announceRemoval();
    expect(await within(chat.closed, "the chat to close")).toBe("io server disconnect");
    expect(await within(script.closed, "the script to close")).toBe("FORBIDDEN");
    expect(await openChat(person).answer).toBe("FORBIDDEN");
    expect(await openScript(person).answer).toBe("permission-denied");
  });
});
