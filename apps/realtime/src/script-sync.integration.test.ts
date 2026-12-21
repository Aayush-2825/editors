/**
 * SV1: live script sync against a real realtime server, a real database and
 * real Hocuspocus provider clients. Before the fix the server dropped every
 * message, so two editors never saw each other.
 */
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { createAuth, createRedisClient } from "@repo/auth";
import {
  createTestDatabase,
  eq,
  generateId,
  invitations,
  projectMemberAssignments,
  projects,
  scripts,
  users,
  workspaceMembers,
  workspaces,
  type TestDatabase,
} from "@repo/db/testing";
import { REALTIME_ACCESS_CHANNEL, type AccessChangedEvent, type AuthEmailPayload } from "@repo/shared";
import WebSocket from "ws";
import * as Y from "yjs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRealtimeServer } from "./index.js";

const SECRET = "realtime-sync-test-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const ORIGIN = "http://sync-a.localhost:3000";
const PASSWORD = "SyncTest!Password123";
const LIMITS = { documentBytes: 20_000, messageBytes: 100_000, connectionsPerDocument: 3 };

let database: TestDatabase;
let server: ReturnType<typeof createRealtimeServer>;
let url = "";
let redis: ReturnType<typeof createRedisClient>;
const mailbox: AuthEmailPayload[] = [];

const ids = { wsA: randomUUID(), wsB: randomUUID(), project: randomUUID(), script: randomUUID(), scriptB: randomUUID() };
type Person = { userId: string; memberId: string; cookie: string };
const people: Record<"owner" | "writer" | "other", Person> = {} as never;
const disposables: Array<() => void> = [];

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0]!)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

async function createPerson(auth: ReturnType<typeof createAuth>, name: string, workspaceId: string, role: "agency_owner" | "scriptwriter") {
  const { db } = database.migrator;
  const email = `${name}-${randomUUID()}@sync.test`;
  const inviterId = generateId();
  await db.insert(users).values({ id: inviterId, name: "Inviter", email: `inviter-${randomUUID()}@sync.test`, emailVerified: true });
  const invitationId = generateId();
  await db.insert(invitations).values({
    id: invitationId,
    workspaceId,
    email,
    role,
    inviterId,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const headers = { "content-type": "application/json", origin: "http://localhost:3000" };
  const signUp = await auth.handler(
    new Request("http://localhost:4000/api/auth/sign-up/email", {
      method: "POST",
      headers,
      body: JSON.stringify({ name, email, password: PASSWORD, invitationId }),
    }),
  );
  expect(signUp.status, await signUp.clone().text()).toBe(200);
  const mail = [...mailbox].reverse().find((m) => m.type === "verification" && m.to === email) as { url: string } | undefined;
  expect(mail, "verification email").toBeDefined();
  const verified = await auth.handler(new Request(mail!.url, { headers: { ...headers, cookie: cookiesOf(signUp) }, redirect: "manual" }));
  expect(verified.status).toBe(302);
  const signIn = await auth.handler(
    new Request("http://localhost:4000/api/auth/sign-in/email", {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password: PASSWORD }),
    }),
  );
  expect(signIn.status, await signIn.clone().text()).toBe(200);
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  const memberId = generateId();
  await db.insert(workspaceMembers).values({ id: memberId, workspaceId, userId: user!.id, role, employmentType: "in_house" });
  return { userId: user!.id, memberId, cookie: cookiesOf(signIn) } satisfies Person;
}

beforeAll(async () => {
  database = await createTestDatabase("realtime_sync");
  const { db } = database.migrator;
  await db.insert(workspaces).values([
    { id: ids.wsA, name: "Sync A", slug: "sync-a" },
    { id: ids.wsB, name: "Sync B", slug: "sync-b" },
  ]);
  const auth = createAuth({
    db: database.runtime.db,
    secret: SECRET,
    baseURL: "http://localhost:4000",
    appURL: "http://localhost:3000",
    rootDomain: "localhost",
    sendEmail: async (payload) => {
      mailbox.push(payload);
    },
  });
  people.owner = await createPerson(auth, "owner", ids.wsA, "agency_owner");
  people.writer = await createPerson(auth, "writer", ids.wsA, "scriptwriter");
  people.other = await createPerson(auth, "other", ids.wsB, "agency_owner");
  await db.insert(projects).values({ id: ids.project, workspaceId: ids.wsA, name: "Film" });
  await db
    .insert(projectMemberAssignments)
    .values({ id: generateId(), workspaceId: ids.wsA, projectId: ids.project, memberId: people.writer.memberId });
  await db.insert(scripts).values([
    { id: ids.script, workspaceId: ids.wsA, projectId: ids.project, title: "Pilot", visibility: "project", createdByUserId: people.owner.userId },
    { id: ids.scriptB, workspaceId: ids.wsB, title: "Other studio", visibility: "workspace", createdByUserId: people.other.userId },
  ]);

  server = createRealtimeServer({
    databaseUrl: database.urls.runtime,
    redisUrl: REDIS_URL,
    authSecret: SECRET,
    appUrl: "http://localhost:3000",
    baseUrl: "http://localhost:4000",
    rootDomain: "localhost",
    yjsLimits: LIMITS,
  });
  await new Promise<void>((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
  url = `ws://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}/yjs`;
  redis = createRedisClient(REDIS_URL);
}, 120_000);

/** Each test starts with no open connection and no loaded document. */
afterEach(async () => {
  for (const dispose of disposables.splice(0)) dispose();
  await until(() => server.hocuspocus.documents.size === 0, "every document to unload");
});

afterAll(async () => {
  for (const dispose of disposables.splice(0)) dispose();
  await server?.close();
  await redis?.quit();
  await database?.drop();
});

/** A WebSocket that carries the session cookie and an Origin, as a browser would. */
const socketWith = (cookie: string, origin = ORIGIN) =>
  class extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      super(address, protocols, { headers: { cookie, origin } });
    }
  };

interface Client {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  text: Y.Text;
  synced: Promise<void>;
  failed: Promise<string>;
  closed: Promise<{ code?: number; reason?: string }>;
}

function connect(person: Person, scriptId: string, options: { name?: string; origin?: string } = {}): Client {
  const doc = new Y.Doc();
  let onSynced!: () => void;
  let onFailed!: (reason: string) => void;
  let onClosed!: (event: { code?: number; reason?: string }) => void;
  const synced = new Promise<void>((resolve) => (onSynced = resolve));
  const failed = new Promise<string>((resolve) => (onFailed = resolve));
  const closed = new Promise<{ code?: number; reason?: string }>((resolve) => (onClosed = resolve));
  const websocketProvider = new HocuspocusProviderWebsocket({
    url,
    WebSocketPolyfill: socketWith(person.cookie, options.origin),
  });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name: options.name ?? `script:${scriptId}`,
    document: doc,
    token: "cookie",
    onSynced: () => onSynced(),
    onAuthenticationFailed: ({ reason }) => onFailed(reason),
    onClose: ({ event }) => onClosed({ code: event?.code, reason: event?.reason }),
  });
  provider.attach();
  disposables.push(() => {
    provider.destroy();
    websocketProvider.destroy();
  });
  return { doc, provider, text: doc.getText("content"), synced, failed, closed };
}

const until = async (check: () => boolean | Promise<boolean>, what: string, ms = 5_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const within = <T>(ms: number, promise: Promise<T>, what: string) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} did not happen within ${ms} ms`)), ms))]);
const storedText = async (scriptId: string) => {
  const [row] = await database.migrator.db.select({ state: scripts.yjsState }).from(scripts).where(eq(scripts.id, scriptId));
  if (!row?.state) return "";
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(Buffer.from(row.state, "base64")));
  return doc.getText("content").toString();
};
const publish = (event: AccessChangedEvent) => redis.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify(event));
const rawUpgrade = (headers: Record<string, string>, path = "/yjs") =>
  new Promise<{ status: number } | { opened: WebSocket }>((resolve) => {
    const ws = new WebSocket(`${url.replace(/\/yjs$/, "")}${path}`, { headers });
    ws.on("unexpected-response", (_req, res) => {
      resolve({ status: res.statusCode ?? 0 });
      ws.terminate();
    });
    ws.on("error", () => undefined);
    ws.on("open", () => resolve({ opened: ws }));
  });

describe("two editors on one script", () => {
  it("see each other's edits, a late third gets the whole text, and the stored state equals both", async () => {
    const a = connect(people.owner, ids.script);
    const b = connect(people.writer, ids.script);
    await Promise.all([a.synced, b.synced]);

    a.text.insert(0, "INT. KITCHEN - DAY. ");
    await until(() => b.text.toString() === "INT. KITCHEN - DAY. ", "B to see A's line");
    b.text.insert(b.text.length, "She pours coffee.");
    await until(() => a.text.toString() === "INT. KITCHEN - DAY. She pours coffee.", "A to see B's line");

    const c = connect(people.owner, ids.script);
    await c.synced;
    await until(() => c.text.toString() === a.text.toString(), "C to get the whole text");

    for (const client of [a, b, c]) client.provider.destroy();
    await until(async () => (await storedText(ids.script)) === "INT. KITCHEN - DAY. She pours coffee.", "the store");
    expect(b.text.toString()).toBe(await storedText(ids.script));
  });
});

describe("who may connect", () => {
  it("refuses a foreign origin with 403 and an unknown path with 400, and accepts the workspace origin", async () => {
    expect(await rawUpgrade({ cookie: people.owner.cookie, origin: "https://evil.example" })).toEqual({ status: 403 });
    expect(await rawUpgrade({ cookie: people.owner.cookie, origin: "http://localhost:3000.evil.example" })).toEqual({ status: 403 });
    expect(await rawUpgrade({ cookie: people.owner.cookie, origin: ORIGIN }, "/not-yjs")).toEqual({ status: 400 });
    const ok = await rawUpgrade({ cookie: people.owner.cookie, origin: ORIGIN });
    expect("opened" in ok).toBe(true);
    if ("opened" in ok) ok.opened.terminate();
  });

  it.each([
    ["a malformed document name", (scriptId: string) => `script:${scriptId}/../x`],
    ["a name that is not a script", () => "workspace:everything"],
    ["a script id that does not exist", () => `script:${randomUUID()}`],
  ])("refuses %s", async (_label, nameOf) => {
    const client = connect(people.owner, ids.script, { name: nameOf(ids.script) });
    expect(await client.failed).toBeTruthy();
  });

  it("refuses another workspace's script, and a person with no session", async () => {
    const foreign = connect(people.owner, ids.scriptB);
    const missing = connect(people.owner, ids.script, { name: `script:${randomUUID()}` });
    const anonymous = connect({ ...people.owner, cookie: "" }, ids.script);
    // The same answer for a script that exists elsewhere and one that does not: no way to probe for ids.
    expect([await foreign.failed, await missing.failed, await anonymous.failed]).toEqual([
      "permission-denied",
      "permission-denied",
      "permission-denied",
    ]);
    expect(await storedText(ids.scriptB)).toBe("");
  });
});

describe("document names", () => {
  it("refuses an uppercase id, and two names that differ only in case never make two documents", async () => {
    const lower = connect(people.owner, ids.script);
    await lower.synced;
    const upper = connect(people.owner, ids.script, { name: `script:${ids.script.toUpperCase()}` });
    // The same answer as for a malformed name.
    const malformed = connect(people.owner, ids.script, { name: "script:not-a-uuid" });
    const answer = (client: Client) => Promise.race([client.failed, client.synced.then(() => "connected")]);
    expect([await answer(upper), await answer(malformed)]).toEqual(["permission-denied", "permission-denied"]);
    expect([...server.hocuspocus.documents.keys()]).toEqual([`script:${ids.script}`]);
  });
});

describe("limits", () => {
  it("closes a connection that sends a message over the limit with 1009", async () => {
    const opened = await rawUpgrade({ cookie: people.owner.cookie, origin: ORIGIN });
    if (!("opened" in opened)) throw new Error("upgrade refused");
    const closed = new Promise<number>((resolve) => opened.opened.on("close", (code) => resolve(code)));
    opened.opened.send(Buffer.alloc(LIMITS.messageBytes + 1_000, 1));
    expect(await closed).toBe(1009);
  });

  it("refuses a connection beyond the per-document limit", async () => {
    const inside = [connect(people.owner, ids.script), connect(people.owner, ids.script), connect(people.writer, ids.script)];
    await Promise.all(inside.map((client) => client.synced));
    const extra = connect(people.owner, ids.script);
    expect(await extra.failed).toMatch(/TOO_MANY/);
    for (const client of inside) client.provider.destroy();
    await until(() => !server.hocuspocus.documents.has(`script:${ids.script}`), "the document to unload");
  });

  it("closes everyone on a document that grows past the limit, and stores nothing of it", async () => {
    const before = await storedText(ids.script);
    const a = connect(people.owner, ids.script);
    await a.synced;
    a.text.insert(0, "x".repeat(LIMITS.documentBytes + 5_000));
    const closed = await a.closed;
    expect(closed.reason).toMatch(/DOCUMENT_TOO_LARGE/);
    await until(() => !server.hocuspocus.documents.has(`script:${ids.script}`), "the document to unload");
    expect(await storedText(ids.script)).toBe(before);
  });
});

describe("access changes reach open documents", () => {
  const opened = async (person: Person) => {
    const owner = connect(people.owner, ids.script);
    const client = connect(person, ids.script);
    await Promise.all([owner.synced, client.synced]);
    return { owner, client };
  };

  it("closes the connection of someone removed from the project, and nothing typed afterwards is kept", async () => {
    const { owner, client } = await opened(people.writer);
    client.text.insert(client.text.length, "before. ");
    await until(() => owner.text.toString().includes("before. "), "the edit before removal");

    await database.migrator.db.delete(projectMemberAssignments).where(eq(projectMemberAssignments.memberId, people.writer.memberId));
    await publish({ workspaceId: ids.wsA, userId: people.writer.userId, change: "assignment_removed", projectIds: [ids.project] });
    // The plan's bound: closed within 5 seconds of the change.
    expect((await within(5_000, client.closed, "the connection to close")).reason).toBe("FORBIDDEN");

    client.text.insert(client.text.length, "AFTER-REMOVAL");
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(owner.text.toString()).not.toContain("AFTER-REMOVAL");
    owner.provider.destroy();
    client.provider.destroy();
    await until(() => !server.hocuspocus.documents.has(`script:${ids.script}`), "the document to unload");
    expect(await storedText(ids.script)).not.toContain("AFTER-REMOVAL");
    await database.migrator.db
      .insert(projectMemberAssignments)
      .values({ id: generateId(), workspaceId: ids.wsA, projectId: ids.project, memberId: people.writer.memberId });
  });

  it("downgrades a connection to read-only when the role loses the right to edit", async () => {
    const { owner, client } = await opened(people.writer);
    await database.migrator.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, people.writer.memberId));
    await publish({ workspaceId: ids.wsA, userId: people.writer.userId, change: "role_changed", projectIds: [] });
    await until(
      () => [...server.hocuspocus.documents.values()].some((doc) => doc.getConnections().some((c) => c.context?.userId === people.writer.userId && c.readOnly)),
      "the connection to become read-only",
    );
    client.text.insert(0, "EDITOR-TYPED");
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(owner.text.toString()).not.toContain("EDITOR-TYPED");
    await database.migrator.db.update(workspaceMembers).set({ role: "scriptwriter" }).where(eq(workspaceMembers.id, people.writer.memberId));
    owner.provider.destroy();
    client.provider.destroy();
  });
});
