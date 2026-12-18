/**
 * A9 review, group A: an `/api/auth/*` request reaches Better Auth only by its
 * canonical path. Dot segments, encoded dots or slashes, backslashes, `;`
 * parameters and doubled slashes are refused with 404 before anything runs,
 * and only the endpoints we keep are forwarded at all (default deny).
 */
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { ENABLED_AUTH_PATHS } from "@repo/auth";
import { eq, users } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, mailbox, startHarnessWith, stopHarness } from "../test/fixtures.js";

const ORIGIN = { origin: "http://localhost:3000" };

/** Each spelling of `/api/auth/<path>` that a URL parser would fold back into it. */
function variants(path: string): string[] {
  const [first, ...rest] = path.slice(1).split("/");
  const tail = rest.join("/");
  return [
    `/api/auth/./${path.slice(1)}`,
    `/api/auth/x/../${path.slice(1)}`,
    `/api/auth/%2e/${path.slice(1)}`,
    `/api/auth/%2E/${path.slice(1)}`,
    `/api/auth/x/%2E%2E/${path.slice(1)}`,
    `/api/auth/x/%2e%2e/${path.slice(1)}`,
    `/api/auth\\${path.slice(1)}`,
    `/api/auth/${first}\\${tail}`,
    `/api/auth/${first}%2f${tail}`,
    `/api/auth/${first}%2F${tail}`,
    `/api/auth/${first}%5c${tail}`,
    `/api/auth${path};x=1`,
    `/api/auth/${first};x=1/${tail}`,
    `/api/auth/${path.slice(1)}/.`,
    `/api/auth//${path.slice(1)}`,
    `/api/auth/${first}//${tail}`,
  ];
}

const FLOWS = [
  ["sign-up", "/sign-up/email", (email: string) => ({ name: "Path Probe", email, password: "a-long-password-123" })],
  ["sign-in", "/sign-in/email", (email: string) => ({ email, password: "a-long-password-123" })],
  ["magic link", "/sign-in/magic-link", (email: string) => ({ email, callbackURL: "http://localhost:3000/" })],
  ["OTP send", "/email-otp/send-verification-otp", (email: string) => ({ email, type: "sign-in" })],
] as const;

let n = 0;
let port = 0;

/**
 * Over a real socket: `app.inject` parses the URL first (dot segments, `%2e`
 * and backslashes are already folded away), a client's bytes are not.
 */
function send(method: string, path: string, headers: Record<string, string>, body?: object) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise<{ statusCode: number; headers: Record<string, unknown>; text: string; json: () => Record<string, unknown> }>(
    (resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method,
          path,
          headers: { ...headers, ...(payload ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) } : {}) },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (text += chunk));
          res.on("end", () =>
            resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) }),
          );
        },
      );
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    },
  );
}

beforeAll(async () => {
  await startHarnessWith(undefined, undefined, undefined, { authRateLimit: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;
});
afterAll(stopHarness);

describe("non-canonical auth paths", () => {
  for (const [label, path, body] of FLOWS) {
    it(`${label}: every variant is 404 and nothing happens`, async () => {
      for (const url of variants(path)) {
        const email = `probe-${++n}@nobody.test`;
        const before = mailbox.sent.length;
        const response = await send("POST", url, { ...ORIGIN, "x-forwarded-for": `198.51.100.${n % 250}` }, body(email));
        expect(response.statusCode, url).toBe(404);
        expect(response.headers["set-cookie"], url).toBeUndefined();
        expect(mailbox.sent.length, url).toBe(before);
        expect(await handle.db.select().from(users).where(eq(users.email, email)), url).toEqual([]);
      }
    });
  }

  it("the 404 is the same as for a route that does not exist", async () => {
    const odd = await send("POST", "/api/auth/./sign-up/email", ORIGIN, {});
    const missing = await send("POST", "/api/nothing-here", ORIGIN, {});
    expect(odd.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    // Fastify's 404 names the method and URL it was given, for every route alike.
    const shape = (body: Record<string, unknown>) => ({ ...body, message: String(body.message).replace(/ \S+ not found$/, " <url> not found") });
    expect(shape(odd.json())).toEqual(shape(missing.json()));
  });
});

describe("default deny", () => {
  it.each([
    "/api/auth/not-an-endpoint",
    "/api/auth/SIGN-UP/EMAIL",
    "/api/auth/sign-up/email/",
    "/api/auth/sign-up/email/extra",
    "/api/auth/organization/create",
  ])("%s is 404", async (url) => {
    const response = await send("POST", url, ORIGIN, {});
    expect(response.statusCode).toBe(404);
  });

  it("a kept endpoint, with a query string, still answers", async () => {
    const response = await send("GET", "/api/auth/get-session?x=1", ORIGIN);
    expect(response.statusCode).toBe(200);
  });

  it("the list of kept endpoints has no parameter-free duplicates or dot segments", () => {
    for (const path of ENABLED_AUTH_PATHS) {
      expect(path).toMatch(/^\/[a-z0-9:/-]+$/);
      expect(path).not.toMatch(/\/\.|\/\//);
    }
  });
});

describe("forged forwarded host (review finding)", () => {
  // The Request URL handed to Better Auth was built as `proto://<host><url>`
  // from the raw X-Forwarded-Host, so a host carrying a path and `?` made
  // Better Auth route `/sign-out` as `/sign-in/email` while the gate and the
  // limiter saw `/sign-out`.
  const FORGED = [
    "localhost:3000/api/auth/sign-in/email?",
    "localhost:3000/api/auth/sign-in/email#",
    "localhost:3000?",
    "localhost:3000#x",
    "evil.test@localhost:3000",
    "localhost:3000\\evil",
    "local host:3000",
    "localhost:3000\tx",
    "localhost:3000, localhost:3000/x?",
  ];

  it.each(FORGED)("%j on POST /api/auth/sign-out is 400 and nothing runs", async (host) => {
    const before = mailbox.sent.length;
    const response = await send(
      "POST",
      "/api/auth/sign-out",
      { ...ORIGIN, "x-forwarded-host": host, "x-forwarded-for": `198.51.100.${++n % 250}` },
      { email: `forged-${n}@nobody.test`, password: "a-long-password-123" },
    );
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("INVALID_HOST");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(mailbox.sent.length).toBe(before);
  });

  it("a forged Host header is refused the same way", async () => {
    const response = await send(
      "POST",
      "/api/auth/sign-out",
      { ...ORIGIN, host: "localhost:3000/api/auth/sign-in/email?" },
      {},
    );
    expect(response.statusCode).toBe(400);
  });

  it("cannot reach /sign-in/email or spend its limit: sign-in attempts through a forged host never count", async () => {
    // Without the fix, this runs the sign-in handler (a 401 or 422 for the bad
    // credentials) while the limiter counts it as /sign-out.
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const response = await send(
        "POST",
        "/api/auth/sign-out",
        { ...ORIGIN, "x-forwarded-host": "localhost:3000/api/auth/sign-in/email?", "x-forwarded-for": "203.0.113.77" },
        { email: "nobody@nobody.test", password: "a-long-password-123" },
      );
      statuses.push(response.statusCode);
    }
    expect(statuses).toEqual(Array(8).fill(400));
  });

  it("a valid forwarded workspace host still works", async () => {
    const response = await send(
      "GET",
      "/api/auth/get-session",
      { ...ORIGIN, "x-forwarded-host": "studio-a.localhost:3000", "x-forwarded-proto": "http" },
    );
    expect(response.statusCode).toBe(200);
  });
});

describe("other flows and methods over the real socket", () => {
  it("a /two-factor/* route: every variant is 404, the canonical one is answered", async () => {
    for (const url of variants("/two-factor/verify-totp")) {
      const response = await send("POST", url, { ...ORIGIN, "x-forwarded-for": `198.51.100.${++n % 250}` }, { code: "123456" });
      expect(response.statusCode, url).toBe(404);
      expect(response.headers["set-cookie"], url).toBeUndefined();
    }
    const canonical = await send("POST", "/api/auth/two-factor/verify-totp", { ...ORIGIN, "x-forwarded-for": "198.51.100.200" }, { code: "123456" });
    expect(canonical.statusCode).toBe(401);
  });

  it.each(["/API/AUTH/sign-in/email", "/Api/Auth/sign-in/email", "/api/AUTH/sign-up/email", "/API/auth/two-factor/verify-totp", "/API/AUTH/sign-in/magic-link", "/API/AUTH/email-otp/send-verification-otp"])(
    "mixed-case %s is 404 and sends nothing",
    async (url) => {
      const before = mailbox.sent.length;
      const response = await send("POST", url, { ...ORIGIN, "x-forwarded-for": `198.51.100.${++n % 250}` }, { email: `case-${n}@nobody.test`, password: "a-long-password-123", type: "sign-in" });
      expect(response.statusCode).toBe(404);
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(mailbox.sent.length).toBe(before);
    },
  );

  it("mixed-case GET and non-canonical variants of /two-factor are 404 too", async () => {
    expect((await send("GET", "/API/AUTH/get-session", ORIGIN)).statusCode).toBe(404);
    expect((await send("POST", "/API/AUTH/./two-factor/verify-totp", ORIGIN, {})).statusCode).toBe(404);
  });

  it("HEAD is not mounted on the auth routes: 404 for every path, canonical or not, and nothing runs", async () => {
    for (const url of ["/api/auth/get-session", "/api/auth/two-factor/verify-totp", "/api/auth/./get-session", "/API/AUTH/get-session", "/api/auth/not-an-endpoint"]) {
      const response = await send("HEAD", url, ORIGIN);
      expect(response.statusCode, url).toBe(404);
      expect(response.headers["set-cookie"], url).toBeUndefined();
      expect(response.text, url).toBe("");
    }
  });

  it("a real preflight is answered by CORS and spends no auth limit", async () => {
    for (let i = 0; i < 30; i++) {
      const response = await send("OPTIONS", "/api/auth/sign-in/email", {
        ...ORIGIN,
        "access-control-request-method": "POST",
        "x-forwarded-for": "198.51.100.210",
      });
      expect(response.statusCode).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe(ORIGIN.origin);
    }
    const real = await send("POST", "/api/auth/sign-in/email", { ...ORIGIN, "x-forwarded-for": "198.51.100.210" }, { email: "nobody@nobody.test", password: "a-long-password-123" });
    expect(real.statusCode).not.toBe(429);
  });

  it("a non-preflight OPTIONS is refused by CORS (400) and never reaches Better Auth or the limiter", async () => {
    for (const url of ["/api/auth/sign-in/email", "/api/auth/two-factor/verify-totp", "/api/auth/get-session", "/api/auth/./sign-in/email", "/API/AUTH/sign-in/email"]) {
      const response = await send("OPTIONS", url, { ...ORIGIN, "x-forwarded-for": "198.51.100.220" }, undefined);
      expect(response.statusCode, url).toBe(400);
      expect(response.text, url).toContain("Invalid Preflight Request");
      expect(response.headers["set-cookie"], url).toBeUndefined();
    }
  });
});
