/**
 * Which `/api/auth/*` endpoints answer. Better Auth's organization endpoints
 * skip `authorize`, so the ones our routes replace are off (`DISABLED_AUTH_PATHS`).
 */
import { createAuth, DISABLED_AUTH_PATHS } from "@repo/auth";
import { eq, invitations, users, workspaceMembers, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PASSWORD, app, handle, startHarness, stopHarness } from "../test/fixtures.js";

/** Endpoints left on. A new one must be added here or blocked, on purpose. */
const KEPT = [
  "/account-info",
  "/callback/:id",
  "/change-email",
  "/change-password",
  "/delete-user",
  "/delete-user/callback",
  "/email-otp/change-email",
  "/email-otp/check-verification-otp",
  "/email-otp/request-email-change",
  "/email-otp/request-password-reset",
  "/email-otp/reset-password",
  "/email-otp/send-verification-otp",
  "/email-otp/verify-email",
  "/error",
  "/forget-password/email-otp",
  "/get-access-token",
  "/get-session",
  "/link-social",
  "/list-accounts",
  "/list-sessions",
  "/magic-link/verify",
  "/ok",
  "/organization/accept-invitation",
  "/organization/check-slug",
  "/organization/has-permission",
  "/organization/leave",
  "/organization/list",
  "/organization/list-user-invitations",
  "/organization/reject-invitation",
  "/organization/set-active",
  "/refresh-token",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/revoke-other-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/send-verification-email",
  "/sign-in/email",
  "/sign-in/email-otp",
  "/sign-in/magic-link",
  "/sign-in/social",
  "/sign-out",
  "/sign-up/email",
  "/two-factor/disable",
  "/two-factor/enable",
  "/two-factor/generate-backup-codes",
  "/two-factor/get-totp-uri",
  "/two-factor/send-otp",
  "/two-factor/verify-backup-code",
  "/two-factor/verify-otp",
  "/two-factor/verify-totp",
  "/unlink-account",
  "/update-session",
  "/update-user",
  "/verify-email",
  "/verify-password",
];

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
  await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: HEADERS,
    payload: { name: who, email, password: PASSWORD },
  });
  const [user] = await handle.db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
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
      expect([403, 404], response.body).toContain(response.statusCode);
      expect(response.body).not.toContain("@starship.test");
    }
    expect(await rows()).toEqual(before);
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

  it("an invited person can accept", async () => {
    await workspaceCall("POST", "/invitations", { email: "joiner@starship.test", role: "editor" });
    const [invitation] = await handle.db.select().from(invitations).where(eq(invitations.email, "joiner@starship.test"));
    const { email, id } = await addUser("joiner");
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${invitation!.id}/accept`,
      headers: { ...HEADERS, cookie: await signIn(email) },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const members = await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, id));
    expect(members).toHaveLength(1);
  });
});
