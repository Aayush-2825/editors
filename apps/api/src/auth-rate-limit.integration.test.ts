/**
 * A9 rate limits on the auth flows, over HTTP with the limiter on.
 * The test server trusts loopback, so `X-Forwarded-For` stands for the client
 * address in most tests; the spoofing tests send from a public address instead.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

const ORIGIN = { origin: "http://localhost:3000" };
const KNOWN = "maya@starship.test";
let n = 0;
/** A fresh documentation-range address, so tests do not share IP buckets. */
const nextIp = () => `198.51.100.${++n}`;
const fresh = (tag: string) => `${tag}-${++n}@nobody.test`;

const post = (path: string, payload: object, ip: string, extra: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: `/api/auth${path}`,
    headers: { ...ORIGIN, "x-forwarded-for": ip, ...extra },
    payload,
  });

const magicLink = (email: string, ip: string) =>
  post("/sign-in/magic-link", { email, callbackURL: "http://localhost:3000/" }, ip);
const signIn = (email: string, ip: string, password = "wrong-password-123") =>
  post("/sign-in/email", { email, password }, ip);

function expectLimited(response: { statusCode: number; json: () => unknown; headers: Record<string, unknown> }) {
  expect(response.statusCode).toBe(429);
  expect(response.json()).toEqual({
    code: "RATE_LIMITED",
    message: "Too many attempts. Try again in a few minutes.",
  });
  expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
}

beforeAll(async () => {
  await startHarnessWith(undefined, undefined, undefined, { authRateLimit: true });
});
afterAll(stopHarness);

describe("per-IP limits", () => {
  it("magic link: the sixth request in a minute from one address is refused", async () => {
    const ip = nextIp();
    for (let i = 0; i < 5; i++) expect((await magicLink(fresh("ip"), ip)).statusCode).toBe(200);
    expectLimited(await magicLink(fresh("ip"), ip));
    expect((await magicLink(fresh("ip"), nextIp())).statusCode).toBe(200);
  });

  it("covers the link form of password reset", async () => {
    const ip = nextIp();
    for (let i = 0; i < 10; i++) {
      const response = await app.inject({
        method: "GET",
        url: `/api/auth/reset-password/not-a-token-${i}?callbackURL=http://localhost:3000/`,
        headers: { ...ORIGIN, "x-forwarded-for": ip },
      });
      expect(response.statusCode).not.toBe(429);
    }
    expectLimited(
      await app.inject({
        method: "GET",
        url: "/api/auth/reset-password/not-a-token?callbackURL=http://localhost:3000/",
        headers: { ...ORIGIN, "x-forwarded-for": ip },
      }),
    );
  });
});

describe("per-email send bucket", () => {
  it.each([
    ["an account", KNOWN],
    ["no account", "ghost@nobody.test"],
  ])("five mails per address in 15 minutes across flows and addresses, for %s", async (_label, email) => {
    const flows = [
      () => magicLink(email, nextIp()),
      () => post("/email-otp/send-verification-otp", { email, type: "sign-in" }, nextIp()),
      () => post("/request-password-reset", { email, redirectTo: "http://localhost:3000/" }, nextIp()),
      () => post("/send-verification-email", { email }, nextIp()),
      () => magicLink(email.toUpperCase(), nextIp()),
    ];
    for (const flow of flows) expect((await flow()).statusCode).toBe(200);
    expectLimited(await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, nextIp()));
  });
});

describe("per-email verify bucket", () => {
  it("ten wrong passwords per address from one IP, then 429; another IP still gets 401", async () => {
    const email = KNOWN;
    const ip = nextIp();
    for (let i = 0; i < 10; i++) expect((await signIn(email, ip)).statusCode).toBe(401);
    expectLimited(await signIn(email, ip));
    // The right password is refused too: the limit does not depend on the answer.
    expectLimited(await signIn(email, ip, PASSWORD));
    expect((await signIn(email, nextIp())).statusCode).toBe(401);
  });

  it("30 per hour per address across IPs; an unknown address is counted the same", async () => {
    // owner@borealis.test has an account; ceiling@nobody.test does not.
    for (const email of ["owner@borealis.test", "ceiling@nobody.test"]) {
      for (let ipIndex = 0; ipIndex < 3; ipIndex++) {
        const ip = nextIp();
        for (let i = 0; i < 10; i++) expect((await signIn(email, ip)).statusCode).toBe(401);
      }
      expectLimited(await signIn(email, nextIp()));
    }
  });
});

describe("client address", () => {
  it("a spoofed X-Forwarded-For from an untrusted peer does not change the key", async () => {
    const send = (spoofed: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/sign-in/magic-link",
        remoteAddress: "203.0.113.50",
        headers: { ...ORIGIN, "x-forwarded-for": spoofed },
        payload: { email: fresh("spoof"), callbackURL: "http://localhost:3000/" },
      });
    for (let i = 0; i < 5; i++) expect((await send(nextIp())).statusCode).toBe(200);
    expectLimited(await send(nextIp()));
  });

  it("the trusted hop's X-Forwarded-For is the client address", async () => {
    // Same peer (loopback, trusted), two clients: separate buckets.
    const a = nextIp();
    for (let i = 0; i < 5; i++) expect((await magicLink(fresh("hop"), a)).statusCode).toBe(200);
    expectLimited(await magicLink(fresh("hop"), a));
    expect((await magicLink(fresh("hop"), nextIp())).statusCode).toBe(200);
  });
});

describe("public lookups by secret", () => {
  it("answer the same 429 after 30 a minute", async () => {
    const ip = nextIp();
    const lookup = () =>
      app.inject({ method: "GET", url: "/api/v1/invitations/nope", headers: { "x-forwarded-for": ip } });
    for (let i = 0; i < 30; i++) expect((await lookup()).statusCode).toBe(404);
    expectLimited(await lookup());
  });
});
