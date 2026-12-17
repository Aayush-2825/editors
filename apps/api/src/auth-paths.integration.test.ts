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
