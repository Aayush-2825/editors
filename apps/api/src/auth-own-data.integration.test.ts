/**
 * Every endpoint left on that returns data answers about the caller only: never
 * another user's email, even when the request names someone else.
 */
import { accounts, eq, invitations, sessions, users, workspaceMembers } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PASSWORD, app, handle, startHarness, stopHarness } from "../test/fixtures.js";

const HEADERS = { origin: "http://localhost:3000" };
const CALLERS = ["editor", "client", "invitee"] as const;
type Caller = (typeof CALLERS)[number];

const cookies = {} as Record<Caller, string>;
const ids = {} as Record<Caller, string>;
/** Every seeded address, and what belongs to the owner of workspace A. */
let emails: string[] = [];
let ownerSecrets: string[] = [];
let ownerId = "";
/** The account row's id, which the account endpoints take. */
let ownerAccountId = "";

async function signIn(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: HEADERS,
    payload: { email, password: PASSWORD },
  });
  return [response.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
}

beforeAll(async () => {
  await startHarness();
  for (const who of CALLERS) {
    const email = `${who}@starship.test`;
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: HEADERS,
      payload: { name: who, email, password: PASSWORD },
    });
    const [user] = await handle.db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
    ids[who] = user!.id;
    cookies[who] = await signIn(email);
  }
  await handle.db.insert(workspaceMembers).values([
    { id: "m-editor", workspaceId: "a", userId: ids.editor, role: "editor" },
    { id: "m-client", workspaceId: "a", userId: ids.client, role: "client_reviewer", clientId: "client-a" },
  ]);
  const [owner] = await handle.db.select().from(users).where(eq(users.email, "maya@starship.test"));
  ownerId = owner!.id;
  await signIn(owner!.email);
  // The invitee has an invitation of their own; invite-a and invite-b are other people's.
  await handle.db.insert(invitations).values({
    id: "invite-mine",
    workspaceId: "a",
    email: "invitee@starship.test",
    role: "editor",
    inviterId: ownerId,
    expiresAt: new Date(Date.now() + 86_400_000),
  });

  const [ownerAccount] = await handle.db.select().from(accounts).where(eq(accounts.userId, ownerId));
  ownerAccountId = ownerAccount!.id;
  const ownerSessions = await handle.db.select().from(sessions).where(eq(sessions.userId, ownerId));
  ownerSecrets = [ownerId, ownerAccount!.id, ...ownerSessions.map((s) => s.token)];
  emails = [
    ...(await handle.db.select({ email: users.email }).from(users)).map((u) => u.email),
    ...(await handle.db.select({ email: invitations.email }).from(invitations)).map((i) => i.email),
  ];
  expect(ownerSessions.length).toBeGreaterThan(0);
}, 60_000);
afterAll(stopHarness);

interface Read {
  method: "GET" | "POST";
  path: string;
  payload?: object;
}

const READS: Record<string, () => Read> = {
  "get-session": () => ({ method: "GET", path: "/get-session" }),
  "list-sessions": () => ({ method: "GET", path: "/list-sessions" }),
  "list-accounts": () => ({ method: "GET", path: `/list-accounts?userId=${ownerId}` }),
  "account-info": () => ({ method: "GET", path: `/account-info?accountId=${ownerAccountId}&userId=${ownerId}` }),
  "get-access-token": () => ({
    method: "POST",
    path: "/get-access-token",
    payload: { accountId: ownerAccountId, userId: ownerId },
  }),
  "refresh-token": () => ({
    method: "POST",
    path: "/refresh-token",
    payload: { accountId: ownerAccountId, userId: ownerId },
  }),
  "organization/list": () => ({ method: "GET", path: "/organization/list" }),
  "organization/list-user-invitations": () => ({ method: "GET", path: "/organization/list-user-invitations" }),
  "organization/list-user-invitations?email": () => ({
    method: "GET",
    path: "/organization/list-user-invitations?email=invitee@a.test",
  }),
  "organization/set-active": () => ({ method: "POST", path: "/organization/set-active", payload: { organizationId: "a" } }),
  "organization/has-permission": () => ({
    method: "POST",
    path: "/organization/has-permission",
    payload: { organizationId: "a", permissions: { member: ["delete"] } },
  }),
  "organization/check-slug": () => ({
    method: "POST",
    path: "/organization/check-slug",
    payload: { slug: "studio-a" },
  }),
};

const call = (who: Caller, { method, path, payload }: Read) =>
  app.inject({
    method,
    url: `/api/auth${path}`,
    headers: { ...HEADERS, cookie: cookies[who] },
    ...(payload ? { payload } : {}),
  });

function expectOwnDataOnly(who: Caller, body: string) {
  for (const email of emails.filter((e) => e !== `${who}@starship.test`)) expect(body).not.toContain(email);
  // The inviter's id is part of the caller's own invitation.
  for (const secret of ownerSecrets.filter((s) => !(who === "invitee" && s === ownerId))) {
    expect(body).not.toContain(secret);
  }
}

describe("kept endpoints return the caller's own data", () => {
  const cases = Object.keys(READS).flatMap((name) => CALLERS.map((who) => [name, who] as const));

  it.each(cases)("%s as %s", async (name, who) => {
    const response = await call(who, READS[name]!());
    expect(response.statusCode, response.body).toBeLessThan(500);
    expectOwnDataOnly(who, response.body);
  });

  it("the reads really answer", async () => {
    expect((await call("editor", READS["get-session"]!())).body).toContain("editor@starship.test");
    expect((await call("editor", READS["organization/list"]!())).body).toContain("studio-a");
    expect((await call("invitee", READS["organization/list-user-invitations"]!())).body).toContain("invite-mine");
    expect((await call("editor", READS["organization/set-active"]!())).body).toContain("studio-a");
    // A client is not a member of another workspace.
    const other = await call("client", { method: "POST", path: "/organization/set-active", payload: { organizationId: "b" } });
    expect(other.statusCode).toBe(403);
  });

  it.each(["account-info", "get-access-token", "refresh-token"])(
    "%s finds nothing when it names another user's account",
    async (name) => {
      const response = await call("editor", READS[name]!());
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
    },
  );

  it("two-factor/get-totp-uri answers with the caller's own secret", async () => {
    const enabled = await call("client", { method: "POST", path: "/two-factor/enable", payload: { password: PASSWORD } });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const response = await call("client", {
      method: "POST",
      path: "/two-factor/get-totp-uri",
      payload: { password: PASSWORD },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(decodeURIComponent(response.body)).toContain("client@starship.test");
    expectOwnDataOnly("client", decodeURIComponent(response.body));
  });

  /** It returns the member it removed; run last, it ends the editor's membership. */
  it("organization/leave answers about the caller only", async () => {
    const response = await call("editor", { method: "POST", path: "/organization/leave", payload: { organizationId: "a" } });
    expect(response.statusCode, response.body).toBe(200);
    expectOwnDataOnly("editor", response.body);
  });
});
