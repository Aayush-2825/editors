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
  waitForLockWaits,
  workspaceMembers,
  workspaces,
  type TestDatabase,
} from "@repo/db/testing";
import { carriesScriptContent, REALTIME_ACCESS_CHANNEL, updateScriptSchema, type AccessChangedEvent, type AuthEmailPayload } from "@repo/shared";
import WebSocket from "ws";
import * as Y from "yjs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createRealtimeServer } from "./index.js";
import { fillEmptyScript, scriptPlainText } from "./script-text.js";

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
const people: Record<"owner" | "writer" | "editor" | "other", Person> = {} as never;
const disposables: Array<() => void> = [];

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0]!)
    .filter((pair) => !pair.endsWith("="))
    .join("; ");

async function createPerson(auth: ReturnType<typeof createAuth>, name: string, workspaceId: string, role: "agency_owner" | "scriptwriter" | "editor") {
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
  people.editor = await createPerson(auth, "editor", ids.wsA, "editor");
  people.other = await createPerson(auth, "other", ids.wsB, "agency_owner");
  await db.insert(projects).values({ id: ids.project, workspaceId: ids.wsA, name: "Film" });
  await db
    .insert(projectMemberAssignments)
    .values([people.writer, people.editor].map(({ memberId }) => ({ id: generateId(), workspaceId: ids.wsA, projectId: ids.project, memberId })));
  await db.insert(scripts).values([
    { id: ids.script, workspaceId: ids.wsA, projectId: ids.project, title: "Pilot", visibility: "project", createdByUserId: people.owner.userId },
    { id: ids.scriptB, workspaceId: ids.wsB, title: "Other studio", visibility: "workspace", createdByUserId: people.other.userId },
  ]);

  server = createRealtimeServer(serverOptions());
  url = await listen(server);
  redis = createRedisClient(REDIS_URL);
}, 120_000);

const serverOptions = () => ({
  databaseUrl: database.urls.runtime,
  redisUrl: REDIS_URL,
  authSecret: SECRET,
  appUrl: "http://localhost:3000",
  baseUrl: "http://localhost:4000",
  rootDomain: "localhost",
  yjsLimits: LIMITS,
});
const listen = async ({ httpServer }: typeof server) => {
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  return `ws://127.0.0.1:${(httpServer.address() as AddressInfo).port}/yjs`;
};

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
  /** The first close: of the document, before the socket's. */
  closed: Promise<{ code?: number; reason?: string }>;
  /** The code of every close. */
  codes: (number | undefined)[];
}

function connect(person: Person, scriptId: string, options: { name?: string; origin?: string; doc?: Y.Doc; token?: null; url?: string } = {}): Client {
  const doc = options.doc ?? new Y.Doc();
  let onSynced!: () => void;
  let onFailed!: (reason: string) => void;
  let onClosed!: (event: { code?: number; reason?: string }) => void;
  const synced = new Promise<void>((resolve) => (onSynced = resolve));
  const failed = new Promise<string>((resolve) => (onFailed = resolve));
  const closed = new Promise<{ code?: number; reason?: string }>((resolve) => (onClosed = resolve));
  const codes: (number | undefined)[] = [];
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: options.url ?? url,
    WebSocketPolyfill: socketWith(person.cookie, options.origin),
  });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name: options.name ?? `script:${scriptId}`,
    document: doc,
    token: options.token === undefined ? "cookie" : options.token,
    onSynced: () => onSynced(),
    onAuthenticationFailed: ({ reason }) => onFailed(reason),
    onClose: ({ event }) => {
      codes.push(event?.code);
      onClosed({ code: event?.code, reason: event?.reason });
    },
  });
  provider.attach();
  disposables.push(() => {
    provider.destroy();
    websocketProvider.destroy();
  });
  return { doc, provider, text: doc.getText("content"), synced, failed, closed, codes };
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

describe("a workspace that is locked", () => {
  const setStatus = async (status: "active" | "past_due" | "read_only" | "suspended") => {
    await database.migrator.db
      .update(workspaces)
      .set({ status, lockSource: status === "read_only" ? "admin" : null })
      .where(eq(workspaces.id, ids.wsA));
    await redis.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: ids.wsA, change: "workspace_status" }));
  };
  afterEach(() => database.migrator.db.update(workspaces).set({ status: "active", lockSource: null }).where(eq(workspaces.id, ids.wsA)));
  const connections = (scriptId: string = ids.script) => server.hocuspocus.documents.get(`script:${scriptId}`)?.getConnections() ?? [];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

  it("closes its scripts within 5 seconds; they open again read-only, and writable once it is unlocked", async () => {
    const [owner, writer] = [connect(people.owner, ids.script), connect(people.writer, ids.script)];
    const other = connect(people.other, ids.scriptB);
    await Promise.all([owner.synced, writer.synced, other.synced]);
    writer.text.insert(0, "before. ");
    await until(() => owner.text.toString().includes("before. "), "the edit before the lock");

    await setStatus("read_only");
    for (const client of [owner, writer]) {
      expect(await within(5_000, client.closed, "the connection to close")).toMatchObject({ reason: "WORKSPACE_STATUS_CHANGED" });
      await until(() => client.codes.includes(4423), "the code of the socket's own close");
    }
    await until(() => connections().length === 2 && connections().every((connection) => connection.readOnly), "both to be back, read-only");
    writer.text.insert(0, "WHILE-LOCKED ");
    await settle();
    expect(owner.text.toString()).not.toContain("WHILE-LOCKED");
    expect(await storedText(ids.script)).not.toContain("WHILE-LOCKED");
    // Another workspace notices nothing.
    expect(connections(ids.scriptB).map((connection) => connection.readOnly)).toEqual([false]);

    await setStatus("active");
    await until(() => connections().length === 2 && connections().every((connection) => !connection.readOnly), "both to be back, writable");
    owner.text.insert(0, "after. ");
    await until(() => writer.text.toString().includes("after. "), "an edit after the unlock");
  });

  it("closes nothing when it only becomes past due: not who may write, nor who only ever reads", async () => {
    const [owner, editor] = [connect(people.owner, ids.script), connect(people.editor, ids.script)];
    await Promise.all([owner.synced, editor.synced]);
    const before = connections();
    expect(before.map((connection) => connection.readOnly).sort()).toEqual([false, true]);
    await setStatus("past_due");
    await settle();
    expect(owner.codes.concat(editor.codes)).toEqual([]);
    expect(connections()).toEqual(before);
  });

  it("is applied by a sweep when its message never came, and so is the unlock", async () => {
    const deaf = createRealtimeServer({ ...serverOptions(), statusSweepMs: 300 });
    const held = () => deaf.hocuspocus.documents.get(`script:${ids.script}`)?.getConnections() ?? [];
    const quietly = (status: "active" | "read_only") => database.migrator.db.update(workspaces).set({ status }).where(eq(workspaces.id, ids.wsA));
    try {
      const writer = connect(people.writer, ids.script, { url: await listen(deaf) });
      await writer.synced;
      await settle();
      expect(held().map((connection) => connection.readOnly)).toEqual([false]);
      await quietly("read_only");
      await until(() => held().length === 1 && held()[0]!.readOnly, "the connection to be read-only");
      await quietly("active");
      await until(() => held().length === 1 && !held()[0]!.readOnly, "the connection to be writable");
    } finally {
      for (const dispose of disposables.splice(0)) dispose();
      await deaf.close();
    }
  });

  /** What the second look, once a connection is registered, does with it. */
  const secondLook = async (readOnly: boolean, scriptId: string) => {
    const connection = { readOnly, close: vi.fn(), webSocket: { close: vi.fn() } };
    await server.hocuspocus.configuration.connected?.({ connection, context: { userId: people.owner.userId, workspaceId: ids.wsA, scriptId } } as never);
    return connection.webSocket.close.mock.calls.map(([code]) => code as number);
  };

  it("sends a connection round again when the answer changed either way while it opened, or could not be read", async () => {
    expect(await secondLook(false, ids.script)).toEqual([]);
    expect(await secondLook(true, ids.script)).toEqual([4423]);
    // Postgres refuses the character, as it would any query while it is down.
    expect(await secondLook(false, "\u0000")).toEqual([4423]);
  });

  it("lets nobody back in when it is suspended", async () => {
    const owner = connect(people.owner, ids.script);
    await owner.synced;
    await setStatus("suspended");
    await within(5_000, owner.closed, "the connection to close");
    await within(5_000, owner.failed, "the next one to be refused");
    expect(connections()).toEqual([]);
  });

  it("catches a connection that was let in just before the lock and opened just after it", async () => {
    const holder = await database.migrator.pool.connect();
    try {
      // The check has read the workspace, still active, and waits for the assignments.
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE project_member_assignments IN ACCESS EXCLUSIVE MODE");
      const writer = connect(people.writer, ids.script);
      await waitForLockWaits(database.runtime.pool, 1);
      await setStatus("read_only");
      await settle();
      await holder.query("COMMIT");
      await writer.synced;
      await until(() => connections().length === 1 && connections()[0]!.readOnly, "the connection to be read-only");
      writer.text.insert(0, "SLIPPED-IN ");
      await settle();
      expect(await storedText(ids.script)).not.toContain("SLIPPED-IN");
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });
});

/** Adds one paragraph to the editor's part of the document, as the web editor stores it. */
const typeLine = (doc: Y.Doc, line: string) => {
  const root = doc.getXmlFragment("document-store");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(line)]);
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", randomUUID());
  container.insert(0, [paragraph]);
  if (root.length === 0) root.insert(0, [new Y.XmlElement("blockGroup")]);
  const group = root.get(0) as Y.XmlElement;
  group.insert(group.length, [container]);
};
const row = async () => (await database.migrator.db.select().from(scripts).where(eq(scripts.id, ids.script)))[0]!;
const setRow = (values: Partial<typeof scripts.$inferInsert>) =>
  database.migrator.db.update(scripts).set(values).where(eq(scripts.id, ids.script));
const linesOf = (doc: Y.Doc) => scriptPlainText(doc).split("\n").filter(Boolean).sort();
const leave = async (...clients: Client[]) => {
  for (const client of clients) client.provider.destroy();
  await until(() => !server.hocuspocus.documents.has(`script:${ids.script}`), "the document to unload");
};

describe("the live document is the only source of a script (SV1b)", () => {
  it("stores plain text that matches what two people wrote", async () => {
    await setRow({ yjsState: null, plainText: "" });
    const a = connect(people.owner, ids.script);
    const b = connect(people.writer, ids.script);
    await Promise.all([a.synced, b.synced]);
    typeLine(a.doc, "INT. KITCHEN - DAY");
    typeLine(b.doc, "She pours coffee.");
    await until(() => linesOf(a.doc).length === 2 && linesOf(b.doc).length === 2, "both to see both lines");
    expect(scriptPlainText(a.doc)).toBe(scriptPlainText(b.doc));
    await leave(a, b);

    const stored = await row();
    expect(stored.plainText).toBe(scriptPlainText(a.doc));
    expect(stored.plainText.split("\n").filter(Boolean).sort()).toEqual(["INT. KITCHEN - DAY", "She pours coffee."]);
    const reopened = new Y.Doc();
    Y.applyUpdate(reopened, new Uint8Array(Buffer.from(stored.yjsState!, "base64")));
    expect(scriptPlainText(reopened)).toBe(stored.plainText);
  }, 20_000);

  it("two people and a save with old content in it never lose an edit", async () => {
    await setRow({ yjsState: null, plainText: "", title: "Pilot" });
    const a = connect(people.owner, ids.script);
    const b = connect(people.writer, ids.script);
    await Promise.all([a.synced, b.synced]);
    typeLine(b.doc, "from B");
    await until(() => linesOf(a.doc).includes("from B"), "A to see B's line");
    const old = { yjsState: Buffer.from(Y.encodeStateAsUpdate(b.doc)).toString("base64"), plainText: "from B" };
    /** What `PATCH /scripts/:id` does with a body: refused as a whole, or written to the row. */
    const save = async (body: object) => {
      const input = updateScriptSchema.parse(body);
      if (carriesScriptContent(input)) return false;
      await setRow(input as Partial<typeof scripts.$inferInsert>);
      return true;
    };
    await save({ title: "Renamed" });
    typeLine(a.doc, "from A");
    await until(() => linesOf(b.doc).includes("from A"), "B to see A's line");
    await leave(a, b);

    // B's tab was open all along and saves what it had before A's line.
    const accepted = await save({ title: "Late save", ...old });
    const c = connect(people.owner, ids.script);
    await c.synced;
    expect(linesOf(c.doc)).toEqual(["from A", "from B"]);
    expect(accepted).toBe(false);
    expect((await row()).title).toBe("Renamed");
  }, 20_000);

  it("opens a script that has text but no document, once, however many times it is loaded", async () => {
    // "AAA=" is an empty document: what a browser sent before the editor wrote to the shared one.
    for (const yjsState of [null, "AAA="]) {
      await setRow({ yjsState, plainText: "First line\n\nThird line" });
      const a = connect(people.owner, ids.script);
      await a.synced;
      expect(scriptPlainText(a.doc)).toBe("First line\n\nThird line");
      await leave(a);
      expect((await row()).plainText).toBe("First line\n\nThird line");

      // The same tab comes back after the server forgot the document: nothing doubles.
      const b = connect(people.writer, ids.script, { doc: a.doc });
      await b.synced;
      typeLine(b.doc, "Fourth line");
      await leave(b);
      expect((await row()).plainText).toBe("First line\n\nThird line\nFourth line");
    }
  }, 30_000);

  it("keeps the text of a script whose stored document is an empty skeleton", async () => {
    const byEditor = new Y.Doc();
    typeLine(byEditor, "");
    const byServer = new Y.Doc();
    fillEmptyScript(byServer, "");
    for (const doc of [byEditor, byServer]) {
      await setRow({ yjsState: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64"), plainText: "The only copy\nof two lines" });
      const a = connect(people.owner, ids.script);
      await a.synced;
      expect(scriptPlainText(a.doc)).toBe("The only copy\nof two lines");
      typeLine(a.doc, "and one more");
      await leave(a);
      expect((await row()).plainText).toBe("The only copy\nof two lines\nand one more");
    }
  }, 20_000);

  it("lets nobody edit a script of an archived project, and still shows it", async () => {
    const setProject = (status: "active" | "archived") =>
      database.migrator.db.update(projects).set({ status }).where(eq(projects.id, ids.project));
    await setRow({ yjsState: null, plainText: "Final script" });
    await setProject("archived");
    try {
      const a = connect(people.owner, ids.script);
      const b = connect(people.writer, ids.script);
      await Promise.all([a.synced, b.synced]);
      expect(scriptPlainText(b.doc)).toBe("Final script");
      expect([a.provider.authorizedScope, b.provider.authorizedScope]).toEqual(["readonly", "readonly"]);
      typeLine(b.doc, "typed after archiving");
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(scriptPlainText(a.doc)).toBe("Final script");
      await leave(a, b);
      expect((await row()).plainText).toBe("Final script");
    } finally {
      await setProject("active");
    }
    const c = connect(people.writer, ids.script);
    await c.synced;
    expect(c.provider.authorizedScope).toBe("read-write");
  }, 20_000);

  it("accepts a browser, which sends its cookie and no token", async () => {
    const a = connect(people.owner, ids.script, { token: null });
    await within(5_000, a.synced, "the first sync");
  });

  // Tried on this server with a second person in the script: writing the row, making everyone
  // reload it, and applying the old state all lose the restored text; only replacing the content
  // inside the live document keeps it. Until SV2 does that, the route answers 409 RESTORE_UNAVAILABLE.
  it.todo("SV2 (SCRIPTS-V2-PLAN 5.2): a restored version survives the other person's next edit");
});
