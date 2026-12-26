/** Which pages may open a chat connection with somebody's cookies, and which may read an answer. */
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { connect as connectTcp, type AddressInfo } from "node:net";
import { createAuth } from "@repo/auth";
import { createTestDatabase, workspaces, type TestDatabase } from "@repo/db/testing";
import type { AuthEmailPayload } from "@repo/shared";
import { io as connectSocket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPerson, type Person } from "../test/people.js";
import { createRealtimeServer } from "./index.js";

const SECRET = "realtime-origin-test-secret-0123456789abcdef";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";

let database: TestDatabase;
let server: ReturnType<typeof createRealtimeServer>;
let owner: Person;
let port = 0;
const mailbox: AuthEmailPayload[] = [];
const disposables: Array<() => void> = [];

beforeAll(async () => {
  database = await createTestDatabase("realtime_origin");
  const [open, closed] = [randomUUID(), randomUUID()];
  await database.migrator.db.insert(workspaces).values([
    { id: open, name: "Origin A", slug: "origin-a" },
    { id: closed, name: "Closed", slug: "origin-closed", status: "suspended" },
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
  owner = await createPerson({ database, mailbox, auth }, "owner", open, "agency_owner");
  server = createRealtimeServer({
    databaseUrl: database.urls.runtime,
    redisUrl: REDIS_URL,
    authSecret: SECRET,
    appUrl: "http://localhost:3000",
    baseUrl: "http://localhost:4000",
    rootDomain: "localhost",
  });
  await new Promise<void>((resolve) => server.httpServer.listen(0, "127.0.0.1", resolve));
  port = (server.httpServer.address() as AddressInfo).port;
}, 120_000);
afterEach(() => {
  for (const dispose of disposables.splice(0)) dispose();
});
afterAll(async () => {
  await server?.close();
  await database?.drop();
});

/** The first request of a connection, as a browser sends it from a page of `origin`. */
const handshake = (origin: string | undefined, method = "GET") =>
  new Promise<{ status: number; allowOrigin: string | undefined; allowCredentials: string | undefined; opened: boolean }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, method, path: "/socket.io/?EIO=4&transport=polling", headers: { cookie: owner.cookie, ...(origin === undefined ? {} : { origin }) } },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += String(chunk)));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            allowOrigin: res.headers["access-control-allow-origin"],
            allowCredentials: res.headers["access-control-allow-credentials"] as string | undefined,
            opened: body.includes('"sid"'),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
const connect = (origin: string | undefined, transport: "websocket" | "polling") => {
  const socket = connectSocket(`http://127.0.0.1:${port}`, {
    forceNew: true,
    reconnection: false,
    transports: [transport],
    auth: { workspaceSlug: "origin-a" },
    extraHeaders: { cookie: owner.cookie, ...(origin === undefined ? {} : { origin }) },
  });
  disposables.push(() => socket.disconnect());
  return new Promise<string>((resolve) => {
    socket.on("connect", () => resolve("connected"));
    socket.on("connect_error", () => resolve("refused"));
  });
};

const FOREIGN = [
  ["another site", "https://evil.example"],
  ["our name at the front of another site", "http://localhost.evil.example"],
  ["a subdomain that is no workspace", "http://nobody.localhost:3000"],
  ["a subdomain below a workspace", "http://x.origin-a.localhost:3000"],
  ["a workspace that is suspended", "http://origin-closed.localhost:3000"],
  ["a page with no origin of its own", "null"],
] as const;

describe("a page that is not ours", () => {
  it.each(FOREIGN)("%s: opens nothing and may read nothing", async (_label, origin) => {
    expect(await handshake(origin)).toEqual({ status: 403, allowOrigin: undefined, allowCredentials: undefined, opened: false });
    expect((await handshake(origin, "OPTIONS")).allowOrigin).toBeUndefined();
    expect(await connect(origin, "websocket")).toBe("refused");
    expect(await connect(origin, "polling")).toBe("refused");
  });
});

/** A WebSocket upgrade as bytes, so that any header can be sent. The first line of the answer. */
const upgrade = (headers: Record<string, string>, path = "/yjs") =>
  new Promise<string>((resolve, reject) => {
    const socket = connectTcp(port, "127.0.0.1", () => {
      const lines = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", Host: `127.0.0.1:${port}`, ...headers };
      socket.write(`GET ${path} HTTP/1.1\r\n${Object.entries(lines).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`);
    });
    let answer = "";
    socket.on("data", (chunk) => {
      answer += chunk.toString("latin1");
      if (answer.includes("\r\n\r\n")) socket.destroy();
    });
    socket.on("close", () => resolve(answer.split("\r\n")[0]!));
    socket.on("error", reject);
  });

describe("the scripts' socket", () => {
  it.each(FOREIGN)("%s: is refused", async (_label, origin) => {
    expect(await upgrade({ Origin: origin })).toBe("HTTP/1.1 403 Forbidden");
  });

  it("opens for a workspace, for the app and with no Origin", async () => {
    for (const headers of [{ Origin: "http://origin-a.localhost:3000" }, { Origin: "http://localhost:3000" }, {}] as Record<string, string>[]) {
      expect(await upgrade(headers)).toBe("HTTP/1.1 101 Switching Protocols");
    }
  });

  it.each(["a b", "[::1", "x:99999", "a/b", "a@b", "%"])("a Host that is none (%s) is refused with 400, and the server goes on", async (host) => {
    expect(await upgrade({ Host: host })).toBe("HTTP/1.1 400 Bad Request");
    expect(await upgrade({})).toBe("HTTP/1.1 101 Switching Protocols");
  });
});

describe("a page of ours", () => {
  it.each([
    ["a workspace", "http://origin-a.localhost:3000"],
    ["the app itself", "http://localhost:3000"],
  ])("%s: connects over either transport, and is named in the answer", async (_label, origin) => {
    expect(await handshake(origin)).toEqual({ status: 200, allowOrigin: origin, allowCredentials: "true", opened: true });
    expect(await connect(origin, "websocket")).toBe("connected");
    expect(await connect(origin, "polling")).toBe("connected");
  });

  it("with no Origin at all, which no page of another site can send, connects and is told of nobody", async () => {
    expect(await handshake(undefined)).toMatchObject({ status: 200, allowOrigin: undefined, opened: true });
    expect(await connect(undefined, "websocket")).toBe("connected");
  });
});
