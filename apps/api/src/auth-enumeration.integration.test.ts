/**
 * A9: sign-up is bound to an invitation, and no sign-up, sign-in or mail-sending
 * answer tells an anonymous caller whether an address is invited or has an
 * account. The server here is invite-only, as in production.
 */
import type { AuthEmailPayload } from "@repo/shared";
import { eq, generateId, invitations, users } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

  it("path variants reach the gate too", async () => {
    for (const url of ["/api/auth/sign-up/email?x=1", "/api/auth/sign-up/email/", "/api/auth//sign-up/email"]) {
      const response = await signUp({ email: "nobody@nobody.test" }, url);
      expect(response.statusCode).toBe(403);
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
