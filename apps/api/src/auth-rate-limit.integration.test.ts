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
const nextIp = () => `198.51.${100 + (++n >> 8)}.${n & 255}`;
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

  it("the per-address bucket is shared by password and OTP sign-in from one IP", async () => {
    // Six password and five OTP attempts: neither flow reaches its own per-IP
    // limit (10 a minute each), but the address has had 11 from this IP.
    const email = KNOWN;
    const ip = nextIp();
    const otp = () => post("/sign-in/email-otp", { email, otp: "000000" }, ip);
    for (let i = 0; i < 6; i++) expect((await signIn(email, ip)).statusCode).toBe(401);
    // Better Auth answers a wrong code 400, then 403 once its own attempt
    // counter for the code is spent; neither is our limit.
    for (let i = 0; i < 4; i++) expect([400, 403]).toContain((await otp()).statusCode);
    expectLimited(await otp());
    // Another address from the same IP is not held back by this one.
    expect((await signIn(fresh("other-address"), ip)).statusCode).toBe(401);
  });

  it("30 per hour per address across IPs; an unknown address is counted the same", async () => {
    // owner@borealis.test has an account; ceiling@nobody.test does not.
    // 60 sequential sign-ins each run scrypt (~8s idle, >15s default under load).
    for (const email of ["owner@borealis.test", "ceiling@nobody.test"]) {
      for (let ipIndex = 0; ipIndex < 3; ipIndex++) {
        const ip = nextIp();
        for (let i = 0; i < 10; i++) expect((await signIn(email, ip)).statusCode).toBe(401);
      }
      expectLimited(await signIn(email, nextIp()));
    }
  }, 60_000);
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

describe("default per-IP bucket", () => {
  it("an enabled auth path with no rule of its own gets 10 a minute per IP", async () => {
    const ip = nextIp();
    const ok = () => app.inject({ method: "GET", url: "/api/auth/ok", headers: { ...ORIGIN, "x-forwarded-for": ip } });
    for (let i = 0; i < 10; i++) expect((await ok()).statusCode).toBe(200);
    expectLimited(await ok());
    // Another address is not affected.
    expect((await app.inject({ method: "GET", url: "/api/auth/ok", headers: { ...ORIGIN, "x-forwarded-for": nextIp() } })).statusCode).toBe(200);
  });
});

describe("per-IP backstop", () => {
  it("100 auth requests a minute from one IP, on any auth path", async () => {
    // Without a session cookie get-session is counted like any other.
    const ip = nextIp();
    const session = () =>
      app.inject({ method: "GET", url: "/api/auth/get-session", headers: { ...ORIGIN, "x-forwarded-for": ip } });
    for (let i = 0; i < 100; i++) expect((await session()).statusCode).toBe(200);
    expectLimited(await session());
    expectLimited(await magicLink(fresh("backstop"), ip));
  });
});

describe("asking who is signed in, which every page does and every return to a tab", () => {
  const session = (ip: string, cookie: string) =>
    app.inject({ method: "GET", url: "/api/auth/get-session", headers: { ...ORIGIN, "x-forwarded-for": ip, cookie } });
  const newSession = async () => {
    const signedIn = await signIn(KNOWN, nextIp(), PASSWORD);
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    return [signedIn.headers["set-cookie"] ?? []].flat().map((line) => line.split(";")[0]!).join("; ");
  };

  it("is counted for each session: several people at one address do not use up each other's, nor sign-in's", async () => {
    const ip = nextIp();
    const people = [await newSession(), await newSession(), await newSession()];
    for (let i = 0; i < 60; i++) {
      for (const cookie of people) expect((await session(ip, cookie)).statusCode).toBe(200);
    }
    expect((await signIn(KNOWN, ip, PASSWORD)).statusCode).toBe(200);
    // Signing in is counted as strictly as before.
    for (let i = 0; i < 9; i++) expect((await signIn(fresh("shared"), ip)).statusCode).toBe(401);
    expectLimited(await signIn(fresh("shared"), ip));
  });

  it("100 a minute for one session, wherever it asks from, and another goes on", async () => {
    const [one, other] = [await newSession(), await newSession()];
    const ip = nextIp();
    for (let i = 0; i < 100; i++) expect((await session(i % 2 ? ip : nextIp(), one)).statusCode).toBe(200);
    expectLimited(await session(ip, one));
    expect((await session(ip, other)).statusCode).toBe(200);
  });

  it("1,000 a minute for one address, so inventing a session for each request gets nobody further", async () => {
    const ip = nextIp();
    let i = 0;
    const invented = () => session(ip, `better-auth.session_token=invented-${i++}`);
    const answers = new Set<number>();
    for (let batch = 0; batch < 20; batch++) {
      for (const { statusCode } of await Promise.all(Array.from({ length: 50 }, invented))) answers.add(statusCode);
    }
    expect([...answers]).toEqual([200]);
    expectLimited(await invented());
  });

  it.each(["", "theme=dark", "better-auth.session_token="])("without a session (cookie %j) it is counted with everything else", async (cookie) => {
    const ip = nextIp();
    for (let i = 0; i < 100; i++) expect((await session(ip, cookie)).statusCode).toBe(200);
    expectLimited(await session(ip, cookie));
    expectLimited(await magicLink(fresh("backstop"), ip));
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

  it("handoff consume: 30 a minute per IP", async () => {
    const ip = nextIp();
    const consume = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/handoff/consume",
        headers: { ...ORIGIN, "x-forwarded-for": ip },
        payload: { token: "not-a-real-token-0000" },
      });
    for (let i = 0; i < 30; i++) expect((await consume()).statusCode).toBe(401);
    expectLimited(await consume());
  });

  it("one-click unsubscribe: 30 a minute per IP", async () => {
    const ip = nextIp();
    const unsubscribe = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/notifications/unsubscribe/not-a-real-token",
        headers: { "x-forwarded-for": ip },
      });
    const first = await unsubscribe();
    expect(first.statusCode).not.toBe(429);
    for (let i = 1; i < 30; i++) expect((await unsubscribe()).statusCode).toBe(first.statusCode);
    expectLimited(await unsubscribe());
  });
});
