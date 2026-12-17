/**
 * A9: sign-up is bound to an invitation, and no sign-up, sign-in or mail-sending
 * answer tells an anonymous caller whether an address is invited or has an
 * account. The server here is invite-only, as in production.
 */
import type { AuthEmailPayload } from "@repo/shared";
import { eq, generateId, invitations, users } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth, hasSignUpProof } from "@repo/auth";
import { app, handle, PASSWORD, startHarnessWith, stopHarness } from "../test/fixtures.js";

const ORIGIN = { origin: "http://localhost:3000" };
const KNOWN = "maya@starship.test";
const sent: AuthEmailPayload[] = [];
const ids: Record<string, string> = {};
const DAY = 86_400_000;

const signUp = (payload: Record<string, unknown>, url = "/api/auth/sign-up/email", cookie?: string) =>
  app.inject({
    method: "POST",
    url,
    headers: { ...ORIGIN, ...(cookie ? { cookie } : {}) },
    payload: { name: "New Person", password: "a-long-password-123", ...payload },
  });

const signIn = (email: string, password: string) =>
  app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: ORIGIN, payload: { email, password } });

const cookiesOf = (headers: Record<string, unknown>) =>
  [headers["set-cookie"] ?? []].flat().map((c) => String(c).split(";")[0]!).join("; ");
const cookieNames = (headers: Record<string, unknown>) =>
  [headers["set-cookie"] ?? []].flat().map((c) => String(c).split("=")[0]).sort();

async function invite(key: string, email: string, status = "pending", expiresInMs = 7 * DAY) {
  ids[key] = generateId();
  await handle.db.insert(invitations).values({
    id: ids[key]!,
    workspaceId: "a",
    email,
    role: "editor",
    status: status as "pending",
    expiresAt: new Date(Date.now() + expiresInMs),
    inviterId: (await handle.db.select({ id: users.id }).from(users).where(eq(users.email, KNOWN)))[0]!.id,
  });
}

/** Opens the newest verification link sent to `email`, from a browser holding `cookie`. */
async function openVerificationLink(email: string, cookie?: string) {
  const mail = [...sent].reverse().find((m) => m.type === "verification" && m.to === email);
  expect(mail).toBeDefined();
  const url = new URL((mail as { url: string }).url);
  const response = await app.inject({
    method: "GET",
    url: `${url.pathname}${url.search}`,
    headers: cookie ? { cookie } : {},
  });
  expect(response.statusCode).toBe(302);
  return response;
}

beforeAll(async () => {
  await startHarnessWith(
    undefined,
    undefined,
    undefined,
    { allowPublicSignUp: false },
    {
      allowPublicSignUp: false,
      sendEmail: async (payload) => {
        sent.push(payload);
      },
    },
  );
  await invite("open", "new-person@nobody.test");
  await invite("known", KNOWN);
  await invite("expired", "expired@nobody.test", "pending", -DAY);
  await invite("canceled", "canceled@nobody.test", "canceled");
  await invite("accepted", "accepted@nobody.test", "accepted");
  await invite("forwarded", "invitee@nobody.test");
  await invite("proof", "proof@nobody.test");
});
afterAll(stopHarness);

describe("sign-up needs the invitation", () => {
  it("every refusal is the same 403", async () => {
    const refusals = [
      await signUp({ email: "nobody@nobody.test" }),
      await signUp({ email: "new-person@nobody.test" }),
      await signUp({ email: "nobody@nobody.test", invitationId: "no-such-invitation" }),
      await signUp({ email: "someone-else@nobody.test", invitationId: ids.open }),
      await signUp({ email: "expired@nobody.test", invitationId: ids.expired }),
      await signUp({ email: "canceled@nobody.test", invitationId: ids.canceled }),
      await signUp({ email: "accepted@nobody.test", invitationId: ids.accepted }),
    ];
    for (const response of refusals) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ code: "INVITE_REQUIRED", message: "Sign-up needs a valid invitation." });
    }
  });

  it("a query string still reaches the gate; other spellings are 404 (auth-paths suite)", async () => {
    expect((await signUp({ email: "nobody@nobody.test" }, "/api/auth/sign-up/email?x=1")).statusCode).toBe(403);
    for (const url of ["/api/auth/sign-up/email/", "/api/auth//sign-up/email"]) {
      expect((await signUp({ email: "nobody@nobody.test" }, url)).statusCode).toBe(404);
    }
  });

  it("an existing account gets the same 200 as a new one, and nothing changes", async () => {
    const fresh = await signUp({ email: "new-person@nobody.test", invitationId: ids.open });
    const existing = await signUp({ email: KNOWN, invitationId: ids.known, password: "attacker-password-1" });
    for (const response of [fresh, existing]) {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ token: null, user: { emailVerified: false } });
    }
    expect(Object.keys(existing.json().user).sort()).toEqual(Object.keys(fresh.json().user).sort());
    expect(cookieNames(existing.headers)).toEqual(cookieNames(fresh.headers));
    expect(cookieNames(fresh.headers)).toEqual(["cs_signup_proof"]);
    // The existing account keeps its password; the attempt's password does nothing.
    expect((await signIn(KNOWN, PASSWORD)).statusCode).toBe(200);
    expect((await signIn(KNOWN, "attacker-password-1")).statusCode).toBe(401);
    // No verification mail goes to the existing address.
    expect(sent.some((m) => m.type === "verification" && m.to === KNOWN)).toBe(false);
  });
});

describe("the verification link and who created the account", () => {
  it("the browser that signed up keeps its password and is signed in by the link", async () => {
    const response = await signUp({ email: "proof@nobody.test", invitationId: ids.proof });
    expect(response.statusCode).toBe(200);
    await openVerificationLink("proof@nobody.test", cookiesOf(response.headers));
    expect((await signIn("proof@nobody.test", "a-long-password-123")).statusCode).toBe(200);
  });

  it("a forwarded link: whoever signed up loses the password when the invitee verifies elsewhere", async () => {
    const response = await signUp({ email: "invitee@nobody.test", invitationId: ids.forwarded });
    expect(response.statusCode).toBe(200);
    await openVerificationLink("invitee@nobody.test");
    expect((await signIn("invitee@nobody.test", "a-long-password-123")).statusCode).toBe(401);
  });

  it("a forged proof cookie is not proof", async () => {
    await invite("forged", "forged@nobody.test");
    const response = await signUp({ email: "forged@nobody.test", invitationId: ids.forged });
    const userId = (response.json() as { user: { id: string } }).user.id;
    await openVerificationLink("forged@nobody.test", `cs_signup_proof=${userId}.bm90LWEtbWFj`);
    expect((await signIn("forged@nobody.test", "a-long-password-123")).statusCode).toBe(401);
  });
});

/** `Set-Cookie` lines for the proof cookie, value replaced by its shape. */
const proofCookies = (headers: Record<string, unknown>) =>
  [headers["set-cookie"] ?? []]
    .flat()
    .map(String)
    .filter((line) => line.startsWith("cs_signup_proof="));
const shapeOf = (line: string) =>
  line.replace(/^cs_signup_proof=([^;]*)/, (_m, value: string) =>
    `cs_signup_proof=${/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(decodeURIComponent(value)) ? "<id>.<mac>" : value}`,
  );
/** A sign-up answer with what must differ (ids, timestamps, the address typed) masked. */
const masked = (body: unknown, email: string) =>
  JSON.parse(
    JSON.stringify(body)
      .replaceAll(email, "<email>")
      .replace(/"id":"[^"]+"/g, '"id":"<id>"')
      .replace(/"(createdAt|updatedAt)":"[^"]+"/g, '"$1":"<date>"'),
  );
const VARYING_HEADERS = new Set(["date", "content-length", "x-request-id"]);
const stableHeaders = (headers: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => !VARYING_HEADERS.has(name))
      .map(([name, value]) => [name, name === "set-cookie" ? [value].flat().map(String).map(shapeOf) : value]),
  );

describe("the sign-up proof cookie", () => {
  it("(a) the library on its own: new and existing match; uninvited is the same 403 as the API's", async () => {
    // Better Auth as production configures it (Secure cookies), with no API in
    // front: the invitation check holds there too (A9 review A).
    await invite("ba-new", "ba-new@nobody.test");
    await invite("ba-known", KNOWN);
    const auth = createAuth({
      db: handle.db,
      secret: "proof-cookie-test-secret-0123456789abcdef",
      baseURL: "https://api.codec.example",
      appURL: "https://app.codec.example",
      rootDomain: "codec.example",
      nodeEnv: "production",
      allowPublicSignUp: false,
      requireEmailVerification: true,
      sendEmail: async () => undefined,
    });
    const call = async (email: string, invitationId?: string) => {
      const response = await auth.handler(
        new Request("https://api.codec.example/api/auth/sign-up/email", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://app.codec.example" },
          body: JSON.stringify({ name: "New Person", email, password: "a-long-password-123", invitationId }),
        }),
      );
      const headers = Object.fromEntries(
        [...response.headers.entries()].filter(([name]) => name !== "set-cookie"),
      ) as Record<string, unknown>;
      headers["set-cookie"] = response.headers.getSetCookie();
      return { status: response.status, headers, body: await response.json(), email };
    };
    const cases = [
      await call("ba-new@nobody.test", ids["ba-new"]), // invited, no account
      await call(KNOWN, ids["ba-known"]), // invited, has an account
    ];
    const uninvitedEmail = `uninvited-${generateId()}@nobody.test`;
    const refusals = [
      await call(uninvitedEmail),
      await call(uninvitedEmail, ids["ba-new"]), // someone else's invitation
      await call("ba-new@nobody.test", "no-such-invitation"),
    ];
    for (const r of refusals) {
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ code: "INVITE_REQUIRED", message: "Sign-up needs a valid invitation." });
      expect(r.headers["set-cookie"]).toEqual([]);
    }
    expect((await handle.db.select().from(users).where(eq(users.email, uninvitedEmail))).length).toBe(0);
    for (const c of cases) {
      expect(c.status).toBe(200);
      expect(proofCookies(c.headers)).toHaveLength(1);
      expect(proofCookies(c.headers).map(shapeOf)).toEqual([
        "cs_signup_proof=<id>.<mac>; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax",
      ]);
    }
    const [first, ...rest] = cases;
    for (const c of rest) {
      expect(stableHeaders(c.headers)).toEqual(stableHeaders(first!.headers));
      expect(masked(c.body, c.email)).toEqual(masked(first!.body, first!.email));
    }
    // Only the real account's proof verifies; the others name ids that belong to no account.
    const [realUser] = await handle.db.select().from(users).where(eq(users.email, "ba-new@nobody.test"));
    expect(realUser).toBeDefined();
    const cookieOf = (c: (typeof cases)[number]) => proofCookies(c.headers)[0]!.split(";")[0]!;
    const verifies = (c: (typeof cases)[number], id: string, email: string) =>
      hasSignUpProof("proof-cookie-test-secret-0123456789abcdef", id, email, cookieOf(c));
    expect(verifies(cases[0]!, realUser!.id, "ba-new@nobody.test")).toBe(true);
    const [knownUser] = await handle.db.select().from(users).where(eq(users.email, KNOWN));
    expect(verifies(cases[1]!, knownUser!.id, KNOWN)).toBe(false);
    expect((cases[1]!.body as { user: { id: string } }).user.id).not.toBe(knownUser!.id);
  });

  it("(a) through the API: new and existing match header for header; uninvited is the gate's 403 with no cookie", async () => {
    await invite("api-new", "api-new@nobody.test");
    await invite("api-known", KNOWN);
    const fresh = await signUp({ email: "api-new@nobody.test", invitationId: ids["api-new"] });
    const existing = await signUp({ email: KNOWN, invitationId: ids["api-known"] });
    const uninvited = await signUp({ email: `uninvited-${generateId()}@nobody.test` });
    expect(fresh.statusCode).toBe(200);
    expect(existing.statusCode).toBe(200);
    expect(stableHeaders(existing.headers)).toEqual(stableHeaders(fresh.headers));
    expect(masked(existing.json(), KNOWN)).toEqual(masked(fresh.json(), "api-new@nobody.test"));
    expect(proofCookies(fresh.headers).map(shapeOf)).toEqual([
      "cs_signup_proof=<id>.<mac>; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax",
    ]);
    expect(uninvited.statusCode).toBe(403);
    expect(uninvited.headers["set-cookie"]).toBeUndefined();
  });

  it("(b) bound to the user id and the email, with a key derived for this purpose", async () => {
    const response = await signUp({ email: "bound@nobody.test", invitationId: (await invite("bound", "bound@nobody.test"), ids.bound) });
    const cookie = cookiesOf(response.headers);
    const [user] = await handle.db.select().from(users).where(eq(users.email, "bound@nobody.test"));
    const secret = "tenant-isolation-test-secret-0123456789";
    expect(hasSignUpProof(secret, user!.id, "bound@nobody.test", cookie)).toBe(true);
    expect(hasSignUpProof(secret, user!.id, "BOUND@nobody.test", cookie)).toBe(true);
    expect(hasSignUpProof(secret, user!.id, "other@nobody.test", cookie)).toBe(false);
    expect(hasSignUpProof(secret, "another-user-id", "bound@nobody.test", cookie)).toBe(false);
    // The raw auth secret is not the key: a MAC made with it, over the same
    // message or the old one, is not a proof.
    const { createHmac } = await import("node:crypto");
    for (const message of [`${user!.id}\nbound@nobody.test`, `signup-proof:${user!.id}`]) {
      const rawKeyMac = createHmac("sha256", secret).update(message).digest("base64url");
      expect(hasSignUpProof(secret, user!.id, "bound@nobody.test", `cs_signup_proof=${user!.id}.${rawKeyMac}`)).toBe(false);
    }
  });

  it("(b) cleared once verified; renewed by a resend only from the browser holding it", async () => {
    await invite("cleared", "cleared@nobody.test");
    const response = await signUp({ email: "cleared@nobody.test", invitationId: ids.cleared });
    const cookie = cookiesOf(response.headers);

    const resend = (withCookie?: string) =>
      app.inject({
        method: "POST",
        url: "/api/auth/send-verification-email",
        headers: { ...ORIGIN, ...(withCookie ? { cookie: withCookie } : {}) },
        payload: { email: "cleared@nobody.test" },
      });
    const renewed = await resend(cookie);
    expect(renewed.statusCode).toBe(200);
    expect(proofCookies(renewed.headers).map(shapeOf)).toEqual([
      "cs_signup_proof=<id>.<mac>; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax",
    ]);
    const stranger = await resend();
    expect(stranger.statusCode).toBe(200);
    expect(proofCookies(stranger.headers)).toEqual([]);
    expect(stranger.body).toBe(renewed.body);
    // A proof for another account, or a forged one, renews nothing either.
    await invite("other-proof", "other-proof@nobody.test");
    const other = cookiesOf((await signUp({ email: "other-proof@nobody.test", invitationId: ids["other-proof"] })).headers);
    const [clearedUser] = await handle.db.select().from(users).where(eq(users.email, "cleared@nobody.test"));
    for (const wrongProof of [other, `cs_signup_proof=${clearedUser!.id}.bm90LWEtbWFj`]) {
      const response = await resend(wrongProof);
      expect(response.statusCode).toBe(200);
      expect(proofCookies(response.headers)).toEqual([]);
    }

    const verified = await openVerificationLink("cleared@nobody.test", cookie);
    expect(proofCookies(verified.headers)).toHaveLength(1);
    expect(proofCookies(verified.headers)[0]).toMatch(/^cs_signup_proof=; Max-Age=0;/);
    expect((await signIn("cleared@nobody.test", "a-long-password-123")).statusCode).toBe(200);
  });

  it("(c) a missing proof is treated like an invalid one: the password is removed", async () => {
    // Covered for both above ("a forwarded link" and "a forged proof cookie");
    // here the browser that signed up drops the cookie before verifying.
    await invite("dropped", "dropped@nobody.test");
    const response = await signUp({ email: "dropped@nobody.test", invitationId: ids.dropped });
    expect(proofCookies(response.headers)).toHaveLength(1);
    await openVerificationLink("dropped@nobody.test", "unrelated=1");
    expect((await signIn("dropped@nobody.test", "a-long-password-123")).statusCode).toBe(401);
  });

  it("(d) sign-up answers no sooner than the mail-flow floor, new or existing", async () => {
    await invite("floor-new", "floor-new@nobody.test");
    await invite("floor-known", KNOWN);
    for (const payload of [
      { email: "floor-new@nobody.test", invitationId: ids["floor-new"] },
      { email: KNOWN, invitationId: ids["floor-known"] },
    ]) {
      const started = Date.now();
      const response = await signUp(payload);
      expect(response.statusCode).toBe(200);
      expect(Date.now() - started).toBeGreaterThanOrEqual(390);
    }
  });
});

describe("no other answer reveals an account", () => {
  it("sign-in: unknown address and wrong password are the same 401", async () => {
    const unknown = await signIn("ghost@nobody.test", "wrong-password-123");
    const wrong = await signIn(KNOWN, "wrong-password-123");
    expect(unknown.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrong.json());
  });

  it.each([
    ["magic link", "/sign-in/magic-link", { callbackURL: "http://localhost:3000/" }],
    ["email OTP", "/email-otp/send-verification-otp", { type: "sign-in" }],
    ["password reset", "/request-password-reset", { redirectTo: "http://localhost:3000/" }],
    ["password reset OTP", "/email-otp/request-password-reset", {}],
    ["resend verification", "/send-verification-email", {}],
  ])("%s answers the same for an account and for none, no faster", async (_label, path, extra) => {
    const send = async (email: string) => {
      const started = Date.now();
      const response = await app.inject({
        method: "POST",
        url: `/api/auth${path}`,
        headers: ORIGIN,
        payload: { email, ...extra },
      });
      return { response, ms: Date.now() - started };
    };
    const known = await send(KNOWN);
    const unknown = await send(`ghost-${generateId()}@nobody.test`);
    expect(unknown.response.statusCode).toBe(known.response.statusCode);
    expect(unknown.response.statusCode).toBe(200);
    expect(unknown.response.body).toBe(known.response.body);
    expect(unknown.ms).toBeGreaterThanOrEqual(390);
  });
});

describe("library errors land in the app", () => {
  it("the library error page redirects to the app root with the code", async () => {
    const response = await app.inject({ method: "GET", url: "/api/auth/error?error=INVALID_TOKEN" });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("http://localhost:3000/?error=INVALID_TOKEN");
  });
});
