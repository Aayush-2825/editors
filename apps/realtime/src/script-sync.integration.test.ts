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
  and,
  auditLogs,
  createTestDatabase,
  eq,
  generateId,
  projectMemberAssignments,
  projects,
  scriptMembers,
  scripts,
  scriptVersions,
  waitForLockWaits,
  workspaceMembers,
  workspaces,
  type TestDatabase,
} from "@repo/db/testing";
import {
  carriesScriptContent,
  LIVE_SCRIPT_CHANNEL,
  liveScriptReplyKey,
  REALTIME_ACCESS_CHANNEL,
  updateScriptSchema,
  type AccessChangedEvent,
  type AuthEmailPayload,
  type LiveScriptReply,
} from "@repo/shared";
import WebSocket from "ws";
import * as Y from "yjs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createPerson as signUpPerson, type Person } from "../test/people.js";
import { createRealtimeServer } from "./index.js";
import { scriptBlocks } from "./script-blocks.js";
import { fillEmptyScript, scriptPlainText } from "./script-text.js";

const SECRET = "realtime-sync-test-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const ORIGIN = "http://sync-a.localhost:3000";
const LIMITS = { documentBytes: 20_000, messageBytes: 100_000, connectionsPerDocument: 3 };

let database: TestDatabase;
let server: ReturnType<typeof createRealtimeServer>;
let url = "";
let redis: ReturnType<typeof createRedisClient>;
const mailbox: AuthEmailPayload[] = [];

const ids = { wsA: randomUUID(), wsB: randomUUID(), project: randomUUID(), script: randomUUID(), scriptB: randomUUID() };
const people: Record<"owner" | "writer" | "editor" | "other", Person> = {} as never;
const disposables: Array<() => void> = [];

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
  const createPerson = signUpPerson.bind(null, { database, mailbox, auth });
  people.owner = await createPerson("owner", ids.wsA, "agency_owner");
  people.writer = await createPerson("writer", ids.wsA, "scriptwriter");
  people.editor = await createPerson("editor", ids.wsA, "editor");
  people.other = await createPerson("other", ids.wsB, "agency_owner");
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
/** Long enough for what should not happen to have happened. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 800));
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
    // Its pages are no longer ours, so the next socket is refused before anything is asked on it,
    // and from the app's own page the document is.
    expect(await rawUpgrade({ cookie: people.owner.cookie, origin: ORIGIN })).toEqual({ status: 403 });
    await within(5_000, connect(people.owner, ids.script, { origin: "http://localhost:3000" }).failed, "the next one to be refused");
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
/** Asks the live server as the API does, over Redis. */
const ask = async (request: object): Promise<LiveScriptReply> => {
  const requestId = randomUUID();
  const waiting = redis.duplicate();
  try {
    await redis.publish(LIVE_SCRIPT_CHANNEL, JSON.stringify({ requestId, scriptId: ids.script, until: Date.now() + 5_000, ...request }));
    const answer = await waiting.blpop(liveScriptReplyKey(requestId), 8);
    if (!answer) throw new Error("the live server did not answer");
    expect(await redis.llen(liveScriptReplyKey(requestId))).toBe(0);
    return JSON.parse(answer[1]) as LiveScriptReply;
  } finally {
    waiting.disconnect();
  }
};
const restoreOf = (versionId: string, actor: Person = people.owner) =>
  ({ kind: "restore", versionId, actorUserId: actor.userId, ipAddress: null, userAgent: null });
/** A version whose document holds these lines. */
const versionOf = async (text: string, scriptId = ids.script, workspaceId = ids.wsA) => {
  const doc = new Y.Doc();
  fillEmptyScript(doc, text);
  const last = await database.migrator.db.select({ n: scriptVersions.versionNumber }).from(scriptVersions).where(eq(scriptVersions.scriptId, scriptId));
  const id = randomUUID();
  await database.migrator.db.insert(scriptVersions).values({
    id, workspaceId, scriptId, versionNumber: Math.max(0, ...last.map(({ n }) => n)) + 1, title: "Kept", label: "Kept",
    yjsState: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64"), plainText: text,
  });
  return id;
};
const leave = async (...clients: Client[]) => {
  for (const client of clients) client.provider.destroy();
  await until(() => !server.hocuspocus.documents.has(`script:${ids.script}`), "the document to unload");
};

describe("the live document is the only source of a script (SV1b)", () => {
  it("stores plain text that matches what two people wrote", async () => {
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "" });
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
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "", title: "Pilot" });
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
      await setRow({ yjsState, yjsStateBin: null, plainText: "First line\n\nThird line" });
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
      await setRow({ yjsState: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64"), yjsStateBin: null, plainText: "The only copy\nof two lines" });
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
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "Final script" });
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

  /** Every line of the live document and of the versions kept before a restore. */
  const kept = async () =>
    (await database.migrator.db.select().from(scriptVersions).where(and(eq(scriptVersions.scriptId, ids.script), eq(scriptVersions.reason, "restore"))).orderBy(scriptVersions.versionNumber));

  // Tried on this server with a second person in the script: writing the row, making everyone
  // reload it, and applying the old state all lose the restored text; only replacing the content
  // inside the live document keeps it.
  it("SV2 (SCRIPTS-V2-PLAN 5.2): a restored version survives the other person's next edit", async () => {
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "" });
    const version = await versionOf("Restored one\nRestored two");
    const a = connect(people.owner, ids.script);
    const b = connect(people.writer, ids.script);
    await Promise.all([a.synced, b.synced]);
    typeLine(b.doc, "written since");
    await until(() => linesOf(a.doc).includes("written since"), "A to see B's line");

    expect(await ask(restoreOf(version))).toEqual({ ok: true });
    await until(() => linesOf(b.doc).includes("Restored one"), "B to see the restored text");
    typeLine(b.doc, "B's next edit");
    await until(() => linesOf(a.doc).includes("B's next edit"), "A to see it");
    const wanted = ["B's next edit", "Restored one", "Restored two"];
    expect([linesOf(a.doc), linesOf(b.doc)]).toEqual([wanted, wanted]);
    await leave(a, b);

    // A refresh shows the same, and what was there before is a version of its own.
    const c = connect(people.owner, ids.script);
    await c.synced;
    expect(linesOf(c.doc)).toEqual(wanted);
    expect((await row()).plainText.split("\n").filter(Boolean).sort()).toEqual(wanted);
    const [before, ...more] = await kept();
    expect(more).toEqual([]);
    expect(before!.plainText.trim()).toBe("written since");
    expect(before).toMatchObject({ createdByUserId: people.owner.userId, reviewStatus: "draft" });
    const audit = await database.migrator.db.select().from(auditLogs).where(and(eq(auditLogs.targetId, ids.script), eq(auditLogs.action, "script.restored")));
    expect(audit.map((entry) => [entry.actorUserId, entry.metadata])).toEqual([[people.owner.userId, { versionId: version, versionNumber: 1, keptVersionId: before!.id }]]);
  }, 20_000);

  it("two people who type all through a restore end with the same text, and no line of theirs is lost", async () => {
    await database.migrator.db.delete(scriptVersions).where(eq(scriptVersions.scriptId, ids.script));
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "" });
    const version = await versionOf("Restored one\nRestored two");
    const a = connect(people.owner, ids.script);
    const b = connect(people.writer, ids.script);
    await Promise.all([a.synced, b.synced]);
    const typed: string[] = [];
    const type = (client: Client, who: string) => {
      const line = `${who} ${String(typed.length).padStart(3, "0")}`;
      typed.push(line);
      typeLine(client.doc, line);
    };
    const typing = setInterval(() => (type(a, "A"), type(b, "B")), 5);
    try {
      await until(() => typed.length > 40, "some lines before");
      expect(await ask(restoreOf(version))).toEqual({ ok: true });
      const then = typed.length;
      await until(() => typed.length > then + 40, "some lines after");
    } finally {
      clearInterval(typing);
    }
    const last = typed.slice(-2);
    await until(() => [a, b].every(({ doc }) => last.every((line) => linesOf(doc).includes(line))), "both to have the last lines");
    expect(scriptPlainText(a.doc)).toBe(scriptPlainText(b.doc));
    const live = linesOf(a.doc);
    expect(live.filter((line) => line.startsWith("Restored"))).toEqual(["Restored one", "Restored two"]);
    const [before] = await kept();
    const old = before!.plainText.split("\n").filter(Boolean);
    expect(old.length).toBeGreaterThan(0);
    expect(old.filter((line) => live.includes(line))).toEqual([]);
    expect([...old, ...live.filter((line) => !line.startsWith("Restored"))].sort()).toEqual([...typed].sort());
    await leave(a, b);
    expect((await row()).plainText.split("\n").filter(Boolean).sort()).toEqual(live);
  }, 30_000);

  it("answers what everyone has at this moment, before it is stored, and of a script nobody has open", async () => {
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "Stored" });
    const read = async () => {
      const reply = await ask({ kind: "read" });
      if (!reply.ok || !reply.snapshot) throw new Error(JSON.stringify(reply));
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(Buffer.from(reply.snapshot.yjsState, "base64")));
      expect(scriptPlainText(doc)).toBe(reply.snapshot.plainText);
      expect(scriptBlocks(doc)).toEqual(reply.snapshot.content);
      return reply.snapshot.plainText;
    };
    expect(await read()).toBe("Stored");
    await until(() => server.hocuspocus.documents.size === 0, "the document to unload");
    const a = connect(people.owner, ids.script);
    await a.synced;
    typeLine(a.doc, "not stored yet");
    await until(() => server.hocuspocus.documents.get(`script:${ids.script}`)!.getXmlFragment("document-store").toString().includes("not stored yet"), "the server to have it");
    expect(await read()).toBe("Stored\nnot stored yet");
    expect(a.codes).toEqual([]);
  }, 20_000);

  it("refuses a restore that may not be, and changes nothing", async () => {
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "As it is" });
    await database.migrator.db.delete(scriptVersions).where(eq(scriptVersions.scriptId, ids.script));
    const version = await versionOf("Older");
    const foreign = await versionOf("Another studio's", ids.scriptB, ids.wsB);
    const beside = randomUUID();
    await database.migrator.db.insert(scripts).values({ id: beside, workspaceId: ids.wsA, projectId: ids.project, title: "Beside it" });
    const neighbour = await versionOf("The script beside it", beside);
    const huge = await versionOf("x".repeat(LIMITS.documentBytes + 1));
    const cases: [object, string][] = [
      [restoreOf(foreign), "VERSION_NOT_FOUND"],
      [restoreOf(neighbour), "VERSION_NOT_FOUND"],
      [restoreOf(randomUUID()), "VERSION_NOT_FOUND"],
      [restoreOf(version, people.editor), "FORBIDDEN"],
      [restoreOf(version, people.other), "FORBIDDEN"],
      [restoreOf(huge), "DOCUMENT_TOO_LARGE"],
    ];
    const a = connect(people.owner, ids.script);
    await a.synced;
    for (const [request, code] of cases) expect(await ask(request), code).toEqual({ ok: false, code });
    expect(linesOf(a.doc)).toEqual(["As it is"]);

    // The database refuses the version that would keep the old text: the old text comes back.
    await database.migrator.pool.query(`
      create function refuse_restore() returns trigger language plpgsql as $$ begin raise exception 'no'; end $$;
      create trigger refuse_restore before insert on script_versions for each row execute function refuse_restore();`);
    try {
      expect(await ask(restoreOf(version))).toEqual({ ok: false, code: "FAILED" });
    } finally {
      await database.migrator.pool.query("drop trigger refuse_restore on script_versions; drop function refuse_restore()");
    }
    typeLine(a.doc, "goes on");
    await leave(a);
    expect((await row()).plainText).toBe("As it is\ngoes on");
    expect(await kept()).toEqual([]);
  }, 30_000);

  describe("something changes between the first look and the write (the script's row is held meanwhile)", () => {
    const setProject = (status: "active" | "archived") => `update projects set status = '${status}' where id = '${ids.project}'`;
    const setWorkspace = (status: "active" | "read_only") => `update workspaces set status = '${status}' where id = '${ids.wsA}'`;
    const setRole = (role: "scriptwriter" | "editor") => `update workspace_members set role = '${role}' where id = '${people.writer.memberId}'`;
    const CHANGES: [string, () => string, () => string, string][] = [
      ["the script is archived", () => `update scripts set archived_at = now() where id = '${ids.script}'`, () => `update scripts set archived_at = null where id = '${ids.script}'`, "SCRIPT_ARCHIVED"],
      ["its project is archived", () => setProject("archived"), () => setProject("active"), "SCRIPT_ARCHIVED"],
      ["the workspace is locked", () => setWorkspace("read_only"), () => setWorkspace("active"), "FORBIDDEN"],
      ["they may only read now", () => setRole("editor"), () => setRole("scriptwriter"), "FORBIDDEN"],
      ["the script is no longer theirs to open", () => `update scripts set visibility = 'restricted' where id = '${ids.script}'`, () => `update scripts set visibility = 'project' where id = '${ids.script}'`, "FORBIDDEN"],
      ["the script is deleted", () => `update scripts set deleted_at = now() where id = '${ids.script}'`, () => `update scripts set deleted_at = null where id = '${ids.script}'`, "SCRIPT_NOT_FOUND"],
    ];

    it.each(CHANGES)("%s: the old text comes back, and what was typed meanwhile stays", async (_what, change, undo, code) => {
      await setRow({ yjsState: null, yjsStateBin: null, plainText: "As it is" });
      await database.migrator.db.delete(scriptVersions).where(eq(scriptVersions.scriptId, ids.script));
      const version = await versionOf("Older");
      const a = connect(people.owner, ids.script);
      await a.synced;
      const holder = await database.migrator.pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("select 1 from scripts where id = $1 for update", [ids.script]);
        const answer = ask(restoreOf(version, people.writer));
        await waitForLockWaits(database.runtime.pool, 1);
        await until(() => linesOf(a.doc).includes("Older"), "the text that is being restored");
        typeLine(a.doc, "typed meanwhile");
        await holder.query(change());
        await holder.query("COMMIT");
        expect(await answer).toEqual({ ok: false, code });
        await until(() => linesOf(a.doc).includes("As it is"), "the old text to come back");
        expect(linesOf(a.doc)).toEqual(["As it is", "typed meanwhile"]);
        expect(await kept()).toEqual([]);
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
        await database.migrator.pool.query(undo());
      }
    }, 20_000);

    it("and what is so from the start is refused before anything is shown", async () => {
      await setRow({ yjsState: null, yjsStateBin: null, plainText: "As it is", archivedAt: new Date() });
      try {
        expect(await ask(restoreOf(await versionOf("Older")))).toEqual({ ok: false, code: "SCRIPT_ARCHIVED" });
        expect((await row()).plainText).toBe("As it is");
      } finally {
        await setRow({ archivedAt: null });
      }
    });
  });

  it("does one request once: with two servers listening, and one after the other when two come together", async () => {
    await database.migrator.db.delete(scriptVersions).where(eq(scriptVersions.scriptId, ids.script));
    await setRow({ yjsState: null, yjsStateBin: null, plainText: "Before" });
    const [first, second] = [await versionOf("First"), await versionOf("Second")];
    const twin = createRealtimeServer(serverOptions());
    await listen(twin);
    try {
      const a = connect(people.owner, ids.script);
      await a.synced;
      expect(await Promise.all([ask(restoreOf(first)), ask(restoreOf(second))])).toEqual([{ ok: true }, { ok: true }]);
      await until(() => linesOf(a.doc).length === 1 && linesOf(a.doc)[0] !== "Before", "the restored text");
      // Long enough for the second server to have done it as well, if it did.
      await settle();
      const [one, two, ...more] = await kept();
      expect(more).toEqual([]);
      expect([one!.versionNumber, two!.versionNumber]).toEqual([3, 4]);
      expect(one!.plainText).toBe("Before");
      expect([two!.plainText, ...linesOf(a.doc)].sort()).toEqual(["First", "Second"]);
    } finally {
      for (const dispose of disposables.splice(0)) dispose();
      await twin.close();
    }
  }, 30_000);
});

describe("access that changed and nobody said so", () => {
  let deaf: typeof server;
  let address = "";
  beforeAll(async () => {
    deaf = createRealtimeServer({ ...serverOptions(), statusSweepMs: 300 });
    address = await listen(deaf);
  });
  afterEach(async () => {
    for (const dispose of disposables.splice(0)) dispose();
    await until(() => deaf.hocuspocus.documents.size === 0, "every document to unload");
  });
  afterAll(() => deaf.close());

  const held = () => deaf.hocuspocus.documents.get(`script:${ids.script}`)?.getConnections() ?? [];
  const open = async (person: Person) => {
    const client = connect(person, ids.script, { url: address });
    await client.synced;
    await until(() => held().length === 1, "the connection");
    return client;
  };
  const becomes = (readOnly: boolean) => until(() => held().length === 1 && held()[0]!.readOnly === readOnly, `a connection with readOnly ${readOnly}`);

  it("an open tab of a project that is archived is told, and may write again when it is not", async () => {
    const writer = await open(people.writer);
    expect(held()[0]!.readOnly).toBe(false);
    await database.migrator.db.update(projects).set({ status: "archived" }).where(eq(projects.id, ids.project));
    try {
      expect(await within(5_000, writer.closed, "the connection to close")).toMatchObject({ reason: "WORKSPACE_STATUS_CHANGED" });
      await becomes(true);
      expect(writer.provider.authorizedScope).toBe("readonly");
    } finally {
      await database.migrator.db.update(projects).set({ status: "active" }).where(eq(projects.id, ids.project));
    }
    await becomes(false);
  }, 20_000);

  it("a scriptwriter who is now an editor only reads", async () => {
    const writer = await open(people.writer);
    await database.migrator.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, people.writer.memberId));
    try {
      await within(5_000, writer.closed, "the connection to close");
      await becomes(true);
    } finally {
      await database.migrator.db.update(workspaceMembers).set({ role: "scriptwriter" }).where(eq(workspaceMembers.id, people.writer.memberId));
    }
  }, 20_000);

  it("an archived script only reads; a deleted one, and one no longer shared by name, is closed", async () => {
    const writer = await open(people.writer);
    await setRow({ archivedAt: new Date() });
    await within(5_000, writer.closed, "the connection to close");
    await becomes(true);
    await setRow({ archivedAt: null });
    await becomes(false);

    await setRow({ deletedAt: new Date() });
    await until(() => held().length === 0, "the deleted script to close");
    expect(await within(5_000, writer.failed, "the refusal")).toBeTruthy();
    await setRow({ deletedAt: null, visibility: "restricted" });
    for (const dispose of disposables.splice(0)) dispose();

    await database.migrator.db.insert(scriptMembers).values({ workspaceId: ids.wsA, scriptId: ids.script, userId: people.writer.userId });
    try {
      const shared = await open(people.writer);
      await database.migrator.db.delete(scriptMembers).where(eq(scriptMembers.scriptId, ids.script));
      expect(await within(5_000, shared.closed, "the connection to close")).toMatchObject({ reason: "FORBIDDEN" });
    } finally {
      await setRow({ visibility: "project" });
    }
  }, 30_000);

  it("a message about the script does it at once", async () => {
    const a = connect(people.writer, ids.script);
    await a.synced;
    await setRow({ visibility: "restricted" });
    try {
      await redis.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: ids.wsA, scriptId: ids.script, change: "script_access" }));
      expect(await within(5_000, a.closed, "the connection to close")).toMatchObject({ reason: "FORBIDDEN" });
    } finally {
      await setRow({ visibility: "project" });
    }
  });
});
