/**
 * Which `/api/auth/*` endpoints answer. Better Auth's organization endpoints
 * skip `authorize`, so the ones our routes replace are off (`DISABLED_AUTH_PATHS`).
 */
import { createAuth, DISABLED_AUTH_PATHS, ENABLED_AUTH_PATHS } from "@repo/auth";
import { and, eq, invitations, users, workspaceMembers, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, inviteUser, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";
import { AUTH_FLOW_RULES } from "./plugins/auth-rate-limit.js";

/** Endpoints left on (`ENABLED_AUTH_PATHS`). A new one must be added there or blocked, on purpose. */
const KEPT = ENABLED_AUTH_PATHS;

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const ROLES = { owner: "agency_owner", pm: "project_manager", editor: "editor", client: "client_reviewer" } as const;
type Who = keyof typeof ROLES;
const cookies = {} as Record<Who, string>;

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

async function addUser(who: string) {
  const email = `${who}@starship.test`;
  const user = { id: (await inviteUser({ email, name: who, headers: HEADERS })).userId };
  return { email, id: user!.id };
}

beforeAll(async () => {
  await startHarness();
  for (const who of ["pm", "editor", "client"] as const) {
    const { email, id } = await addUser(who);
    await handle.db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: id,
      role: ROLES[who],
      clientId: who === "client" ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
}, 60_000);
afterAll(stopHarness);

/** Payloads the library would act on if the endpoint were on. */
const BLOCKED: Record<(typeof DISABLED_AUTH_PATHS)[number], { method: "GET" | "POST"; input: object }> = {
  "/organization/create": { method: "POST", input: { name: "Second", slug: "second-studio" } },
  "/organization/update": { method: "POST", input: { organizationId: "a", data: { name: "Renamed" } } },
  "/organization/delete": { method: "POST", input: { organizationId: "a" } },
  "/organization/invite-member": {
    method: "POST",
    input: { organizationId: "a", email: "new@starship.test", role: "editor" },
  },
  "/organization/accept-invitation": { method: "POST", input: { invitationId: "invite-a" } },
  "/organization/cancel-invitation": { method: "POST", input: { invitationId: "invite-a" } },
  "/organization/get-invitation": { method: "GET", input: { id: "invite-a" } },
  "/organization/list-invitations": { method: "GET", input: { organizationId: "a" } },
  "/organization/update-member-role": {
    method: "POST",
    input: { organizationId: "a", memberId: "m-editor", role: "scriptwriter" },
  },
  "/organization/remove-member": { method: "POST", input: { organizationId: "a", memberIdOrEmail: "m-client" } },
  "/organization/list-members": { method: "GET", input: { organizationId: "a" } },
  "/organization/get-full-organization": { method: "GET", input: { organizationId: "a" } },
  "/organization/get-organization": { method: "GET", input: { organizationId: "a" } },
  "/organization/get-active-member": { method: "GET", input: {} },
  "/organization/get-active-member-role": { method: "GET", input: {} },
  "/organization/leave": { method: "POST", input: { organizationId: "a" } },
  "/organization/reject-invitation": { method: "POST", input: { invitationId: "invite-a" } },
  "/organization/list": { method: "GET", input: {} },
  "/organization/set-active": { method: "POST", input: { organizationId: "a" } },
  "/organization/list-user-invitations": { method: "GET", input: {} },
  "/organization/check-slug": { method: "POST", input: { slug: "a" } },
  "/organization/has-permission": { method: "POST", input: { organizationId: "a", permissions: { member: ["delete"] } } },
};

const rows = () =>
  Promise.all([workspaces, workspaceMembers, invitations].map((table) => handle.db.select().from(table)));

function call(who: Who, method: "GET" | "POST", path: string, input: object) {
  const query = method === "GET" ? `?${new URLSearchParams(input as Record<string, string>)}` : "";
  return app.inject({
    method,
    url: `/api/auth${path}${query}`,
    headers: { ...HEADERS, cookie: cookies[who] },
    ...(method === "POST" ? { payload: input } : {}),
  });
}

describe("blocked organization endpoints", () => {
  const cases = DISABLED_AUTH_PATHS.flatMap((path) =>
    (Object.keys(ROLES) as Who[]).map((who) => [path, who] as const),
  );

  it.each(cases)("%s as %s", async (path, who) => {
    const before = await rows();
    for (const variant of [path, `${path}/`]) {
      const response = await call(who, BLOCKED[path].method, variant, BLOCKED[path].input);
      expect(response.statusCode, response.body).toBe(404);
      expect(response.body).not.toContain("@starship.test");
    }
    expect(await rows()).toEqual(before);
  });

  it("check-slug and has-permission are off: they would tell a caller which workspaces exist and what it may do", async () => {
    // The web app calls neither (A9 review E).
    const slug = await call("owner", "POST", "/organization/check-slug", { slug: "a" });
    expect(slug.statusCode).toBe(404);
    const permission = await call("owner", "POST", "/organization/has-permission", {
      organizationId: "a",
      permissions: { member: ["delete"] },
    });
    expect(permission.statusCode).toBe(404);
    expect(KEPT).not.toContain("/organization/check-slug");
    expect(KEPT).not.toContain("/organization/has-permission");
  });

  it("every endpoint the library mounts is either blocked or listed as kept", () => {
    const provider = { clientId: "id", clientSecret: "secret" };
    const auth = createAuth({
      db: handle.db,
      secret: "endpoint-inventory-secret-0123456789",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      nodeEnv: "test",
      sendEmail: async () => undefined,
      socialProviders: { google: provider, github: provider },
    });
    const mounted = Object.values(auth.api as Record<string, { path?: string }>).flatMap((e) => e.path ?? []);
    expect([...new Set(mounted)].sort()).toEqual([...KEPT, ...DISABLED_AUTH_PATHS].sort());
  });

  it("every enabled endpoint that is not GET-only has its own rate-limit rule", () => {
    const provider = { clientId: "id", clientSecret: "secret" };
    const auth = createAuth({
      db: handle.db,
      secret: "endpoint-inventory-secret-0123456789",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      nodeEnv: "test",
      sendEmail: async () => undefined,
      socialProviders: { google: provider, github: provider },
    });
    const methods = new Map<string, Set<string>>();
    for (const endpoint of Object.values(auth.api as Record<string, { path?: string; options?: { method?: string | string[] } }>)) {
      if (!endpoint.path) continue;
      const set = methods.get(endpoint.path) ?? new Set<string>();
      for (const m of [endpoint.options?.method ?? "*"].flat()) set.add(m);
      methods.set(endpoint.path, set);
    }
    const missing = ENABLED_AUTH_PATHS.filter((path) => {
      const verbs = methods.get(path) ?? new Set(["*"]);
      const getOnly = [...verbs].every((verb) => verb === "GET");
      return !getOnly && !AUTH_FLOW_RULES[path];
    });
    expect(missing).toEqual([]);
  });
});

describe("the app's own routes still work", () => {
  const workspaceCall = (method: "POST" | "PATCH" | "DELETE" | "GET", url: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1/workspace${url}`,
      headers: { ...HEADERS, cookie: cookies.owner },
      ...(payload ? { payload } : {}),
    });

  it("invite, list, cancel, change role and remove", async () => {
    const invited = await workspaceCall("POST", "/invitations", { email: "hire@starship.test", role: "editor" });
    expect(invited.statusCode, invited.body).toBeLessThan(300);
    const [invitation] = await handle.db.select().from(invitations).where(eq(invitations.email, "hire@starship.test"));
    expect((await workspaceCall("GET", "/invitations")).body).toContain("hire@starship.test");
    expect((await workspaceCall("DELETE", `/invitations/${invitation!.id}`)).statusCode).toBe(200);

    expect((await workspaceCall("GET", "/members")).statusCode).toBe(200);
    expect((await workspaceCall("PATCH", "/members/m-editor/role", { role: "scriptwriter" })).statusCode).toBe(200);
    expect((await workspaceCall("DELETE", "/members/m-editor")).statusCode).toBe(200);
  });
});

/** Workspace and invitation internals are not for a client (§5.6). */
describe("a client_reviewer reads no internal fields", () => {
  const WORKSPACE = [
    "planConfig",
    "lockSource",
    "setupFeeStatus",
    "payoutsEnabled",
    "metadata",
    "rowVersion",
    "eventSeq",
  ];
  const INVITATION = ["inviterId", "projectIds", "employmentType", "clientId"];

  beforeAll(async () => {
    const [owner] = await handle.db.select().from(users).where(eq(users.email, "maya@starship.test"));
    // The fixture that created this client left its invitation pending; one address has one pending invitation (0019).
    await handle.db
      .update(invitations)
      .set({ status: "canceled" })
      .where(and(eq(invitations.email, "client@starship.test"), eq(invitations.status, "pending")));
    await handle.db.insert(invitations).values({
      id: "invite-client-own",
      workspaceId: "a",
      email: "client@starship.test",
      role: "client_reviewer",
      inviterId: owner!.id,
      clientId: "client-a",
      projectIds: ["project-a"],
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  });

  it.each([
    ["GET", "/organization/list", {}, WORKSPACE],
    ["POST", "/organization/set-active", { organizationId: "a" }, WORKSPACE],
    ["GET", "/organization/list-user-invitations", {}, INVITATION],
  ] as const)("%s %s", async (method, path, input, fields) => {
    const response = await call("client", method, path, input);
    expect(fields.filter((field) => response.body.includes(`"${field}"`))).toEqual([]);
  });

  /** Leaving would skip the audit row, the epoch bump and the socket eviction. */
  it("cannot leave the workspace through the library", async () => {
    const response = await call("client", "POST", "/organization/leave", { organizationId: "a" });
    expect(response.statusCode, response.body).toBe(404);
    expect(await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-client"))).toHaveLength(1);
  });

  it("cannot reject their own invitation through the library", async () => {
    const response = await call("client", "POST", "/organization/reject-invitation", {
      invitationId: "invite-client-own",
    });
    expect(response.statusCode, response.body).toBe(404);
    const [row] = await handle.db.select().from(invitations).where(eq(invitations.id, "invite-client-own"));
    expect(row!.status).toBe("pending");
  });
});

/** The library's own server calls must not take these from the caller either. */
describe("member and invitation fields the library cannot set", () => {
  const SENT = { employmentType: "freelancer", clientId: "client-a", projectIds: ["project-a"] };
  const library = () =>
    createAuth({
      db: handle.db,
      secret: "test-secret-at-least-32-characters-long",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      nodeEnv: "test",
      sendEmail: async () => undefined,
    });

  it("a member added with them keeps the defaults", async () => {
    const { id } = await addUser("added");
    await library().api.addMember({
      body: { userId: id, role: "editor", organizationId: "a", ...SENT },
    });
    const [row] = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, id));
    expect({ employmentType: row!.employmentType, clientId: row!.clientId }).toEqual({
      employmentType: "in_house",
      clientId: null,
    });
  });

  it("every additional field is input: false", () => {
    const plugin = library().options.plugins.find((p) => p.id === "organization") as unknown as {
      options: { schema: Record<"member" | "invitation", { additionalFields: Record<string, { input?: boolean }> }> };
    };
    for (const model of ["member", "invitation"] as const) {
      const fields = Object.entries(plugin.options.schema[model].additionalFields);
      expect(fields.filter(([, field]) => field.input !== false).map(([name]) => `${model}.${name}`)).toEqual([]);
    }
  });
});

/** Our accept route is the only one; the library's answers 404 even to the invitee. */
describe("accepting an invitation", () => {
  let next = 0;

  /** A pending invitation and a signed-in account for its address. */
  async function invited(verified = true) {
    const who = `guest${++next}`;
    const [owner] = await handle.db.select().from(users).where(eq(users.email, "maya@starship.test"));
    await handle.db.insert(invitations).values({
      id: `invite-${who}`,
      workspaceId: "a",
      email: `${who}@starship.test`,
      role: "editor",
      inviterId: owner!.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const { email, id } = await addUser(who);
    const cookie = await signIn(email);
    if (!verified) await handle.db.update(users).set({ emailVerified: false }).where(eq(users.id, id));
    return { id, cookie, invitation: `invite-${who}` };
  }

  const accept = (invitation: string, cookie: string) =>
    app.inject({
      method: "POST",
      url: `/api/v1/invitations/${invitation}/accept`,
      headers: { ...HEADERS, cookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });

  async function expectNotJoined(userId: string, invitation: string) {
    expect(await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, userId))).toEqual([]);
    const [row] = await handle.db.select().from(invitations).where(eq(invitations.id, invitation));
    expect(row!.status).toBe("pending");
  }

  it("a verified invited user joins", async () => {
    const { id, cookie, invitation } = await invited();
    const response = await accept(invitation, cookie);
    expect(response.statusCode, response.body).toBe(200);
    expect(await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, id))).toHaveLength(1);
  });

  it("an unverified account cannot accept", async () => {
    const { id, cookie, invitation } = await invited(false);
    expect((await accept(invitation, cookie)).statusCode).toBe(403);
    await expectNotJoined(id, invitation);
  });

  it.each(["read_only", "suspended"] as const)("a %s workspace refuses acceptance", async (status) => {
    const { id, cookie, invitation } = await invited();
    await handle.db.update(workspaces).set({ status }).where(eq(workspaces.id, "a"));
    try {
      expect((await accept(invitation, cookie)).statusCode).toBe(403);
      await expectNotJoined(id, invitation);
    } finally {
      await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
    }
  });

  it("a user cannot accept an invitation addressed to someone else", async () => {
    const theirs = await invited();
    const me = await invited();
    expect((await accept(theirs.invitation, me.cookie)).statusCode).toBe(404);
    await expectNotJoined(me.id, theirs.invitation);
  });

  it("the invitee cannot use the library's endpoint", async () => {
    const { id, cookie, invitation } = await invited();
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/organization/accept-invitation",
      headers: { ...HEADERS, cookie },
      payload: { invitationId: invitation },
    });
    expect(response.statusCode).toBe(404);
    await expectNotJoined(id, invitation);
  });
});

/**
 * A9 decisions on the library's account endpoints. `/change-email` and the
 * OTP email change stay off (A2.3: an account could move onto an invited
 * address); `/delete-user` stays off (our `DELETE /api/v1/me` anonymises and
 * closes review seats instead); `/update-user` keeps the name only.
 */
describe("account endpoint decisions", () => {
  const me = async () => (await handle.db.select().from(users).where(eq(users.email, "editor@starship.test")))[0]!;

  it("/change-email and the OTP email change are refused and change nothing", async () => {
    const before = await me();
    const change = await call("editor", "POST", "/change-email", { newEmail: "moved@starship.test" });
    expect(change.statusCode).toBe(400);
    expect(change.json()).toMatchObject({ code: "CHANGE_EMAIL_DISABLED" });
    for (const [path, input] of [
      ["/email-otp/request-email-change", { newEmail: "moved@starship.test" }],
      ["/email-otp/change-email", { newEmail: "moved@starship.test", otp: "000000" }],
    ] as const) {
      expect((await call("editor", "POST", path, input)).statusCode).toBe(400);
    }
    expect((await me()).email).toBe(before.email);
  });

  it("/delete-user and its callback are refused and the account stays", async () => {
    const remove = await call("editor", "POST", "/delete-user", { password: PASSWORD });
    expect(remove.statusCode).toBe(404);
    const callback = await call("editor", "GET", "/delete-user/callback", { token: "anything" });
    expect(callback.statusCode).toBe(404);
    expect((await me()).deletedAt).toBeNull();
  });

  it("/update-user sets a valid name and nothing else", async () => {
    const renamed = await call("editor", "POST", "/update-user", { name: "Ed Itor" });
    expect(renamed.statusCode).toBe(200);
    expect((await me()).name).toBe("Ed Itor");

    const flags = await call("editor", "POST", "/update-user", {
      name: "Ed Itor",
      isPlatformAdmin: true,
      emailVerified: false,
      deletedAt: new Date().toISOString(),
    });
    expect(flags.statusCode).toBe(400);
    const row = await me();
    expect(row.isPlatformAdmin).toBe(false);
    expect(row.emailVerified).toBe(true);
    expect(row.deletedAt).toBeNull();

    const email = await call("editor", "POST", "/update-user", { email: "moved@starship.test" });
    expect(email.statusCode).toBe(400);
    expect(email.json()).toMatchObject({ code: "EMAIL_CAN_NOT_BE_UPDATED" });
  });

  it("/update-user refuses an image and a bad name", async () => {
    const image = await call("editor", "POST", "/update-user", { image: "https://tracker.example/pixel.png" });
    expect(image.statusCode).toBe(400);
    expect(image.json()).toMatchObject({ code: "IMAGE_NOT_ALLOWED" });
    // Clearing the image is allowed.
    expect((await call("editor", "POST", "/update-user", { image: null })).statusCode).toBe(200);

    for (const name of ["", "   ", "x".repeat(101), "Ed\u0000itor", "Ed‮itor", "<b>Ed</b>", "Visit https://evil.example", "www.evil.example"]) {
      const response = await call("editor", "POST", "/update-user", { name });
      expect(response.statusCode, JSON.stringify(name)).toBe(400);
      expect(response.json()).toMatchObject({ code: "INVALID_NAME" });
    }
    expect((await me()).name).toBe("Ed Itor");
    expect((await me()).image).toBeNull();
  });

  it("sign-up refuses an image and a bad name too", async () => {
    const [owner] = await handle.db.select().from(users).where(eq(users.email, "maya@starship.test"));
    await handle.db.insert(invitations).values({
      id: "invite-bad-name",
      workspaceId: "a",
      email: "bad-name@starship.test",
      role: "editor",
      inviterId: owner!.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const attempt = (payload: object) =>
      app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: HEADERS,
        payload: { email: "bad-name@starship.test", password: PASSWORD, invitationId: "invite-bad-name", ...payload },
      });
    const badName = await attempt({ name: "<script>" });
    expect(badName.statusCode).toBe(400);
    expect(badName.json()).toMatchObject({ code: "INVALID_NAME" });
    const image = await attempt({ name: "Fine Name", image: "https://tracker.example/pixel.png" });
    expect(image.statusCode).toBe(400);
    expect(image.json()).toMatchObject({ code: "IMAGE_NOT_ALLOWED" });
    expect(await handle.db.select().from(users).where(eq(users.email, "bad-name@starship.test"))).toEqual([]);
  });
});
