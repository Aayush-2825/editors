import {
  createAuth,
  createRedisClient,
  type SendAuthEmailFn,
} from "@repo/auth";
import {
  and,
  auditLogs,
  clients,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  sessions,
  users,
  workspaceMembers,
  workspaces,
  sql,
  testDatabaseUrls,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";

function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return "";
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : [setCookieHeader];
  return list
    .map((c) => c.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

describe("apps/api Invitation role & security integration tests", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-inv-${runTag}`;
  const workspaceSlug = `inv-studio-${runTag}`;
  const clientId = `client-inv-${runTag}`;
  const password = "InviteTestPassword!123";

  const ownerEmail = `inv-owner-${runTag}@example.com`;
  const createdUserEmails: string[] = [ownerEmail];

  const domainConfig: DomainConfig = {
    nodeEnv: "test",
    rootDomain: "localhost",
    appDomain: "localhost",
    apiDomain: "localhost",
    realtimeDomain: "localhost",
    appUrl: "http://localhost:3000",
    apiUrl: "http://localhost:4000",
  };

  let app: Awaited<ReturnType<typeof buildApiServer>>;
  let ownerUserId = "";
  let ownerCookies = "";
  const sentEmails: Array<{ type: string; to: string; url?: string; otp?: string }> = [];

  const captureEmail: SendAuthEmailFn = async (payload) => {
    sentEmails.push({
      type: payload.type,
      to: payload.to,
      url: "url" in payload ? payload.url : undefined,
      otp: "otp" in payload ? payload.otp : undefined,
    });
  };

  async function pendingInvitationId(email: string) {
    const [row] = await dbHandle.db
      .select({ id: invitations.id })
      .from(invitations)
      .where(and(eq(invitations.email, email), eq(invitations.status, "pending")))
      .limit(1);
    return row?.id;
  }

  /**
   * Signs up through the invitation (A9). The browser then holds the sign-up
   * proof cookie and no session: sign-up opens none, and sign-in is refused
   * until the address is verified.
   */
  async function signUp(email: string, name: string, callbackURL?: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email, password, name, callbackURL, invitationId: await pendingInvitationId(email) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ token: string | null }>().token).toBeNull();
    const signedIn = await signIn(email);
    expect(signedIn.statusCode).toBe(403);
    expect(signedIn.json<{ code: string }>().code).toBe("EMAIL_NOT_VERIFIED");
    return extractCookies(res.headers["set-cookie"]);
  }

  /** Opens the emailed link, expecting to be sent on to `redirectsTo`. `cookie` is the clicking browser's session, if it has one. */
  async function followVerificationLink(
    email: string,
    cookie?: string,
    redirectsTo = "/",
  ) {
    const link = [...sentEmails].reverse().find(
      (e) => e.type === "verification" && e.to === email,
    )?.url;
    expect(link).toBeDefined();
    const url = new URL(link!);
    const res = await app.inject({
      method: "GET",
      url: `${url.pathname}${url.search}`,
      headers: cookie ? { cookie } : {},
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(redirectsTo);
    return extractCookies(res.headers["set-cookie"]);
  }

  /** Signs up, then opens the link from the same browser, which signs it in. */
  async function signUpVerified(email: string, name: string) {
    const cookie = await signUp(email, name);
    return followVerificationLink(email, cookie);
  }

  function accept(invitationId: string, cookie: string) {
    return app.inject({
      method: "POST",
      url: `/api/v1/invitations/${invitationId}/accept`,
      headers: { cookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
  }

  function signIn(email: string) {
    return app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email, password },
    });
  }

  function postAuth(path: string, payload: object, cookie?: string) {
    return app.inject({
      method: "POST",
      url: `/api/auth${path}`,
      headers: { origin: "http://localhost:3000", ...(cookie ? { cookie } : {}) },
      payload,
    });
  }

  function lastEmail(type: string, to: string) {
    return [...sentEmails].reverse().find((e) => e.type === type && e.to === to);
  }

  /** The mailbox owner asks for an emailed code and reads it. */
  async function requestCode(email: string, type: string) {
    const res = await postAuth("/email-otp/send-verification-otp", { email, type });
    expect(res.statusCode).toBe(200);
    const otp = lastEmail("email_otp", email)?.otp;
    expect(otp).toBeDefined();
    return otp!;
  }

  /** Someone who only knows the invited address signs up with it first. */
  async function squat(label: string) {
    const email = `inv-${label}-${runTag}@example.com`;
    const invitationId = await inviteEditor(email);
    const squatterCookie = await signUp(email, "Squatter");
    return { email, invitationId, squatterCookie };
  }

  /** The squatter keeps neither the session nor the password. */
  async function expectSquatterLockedOut(
    squatted: Awaited<ReturnType<typeof squat>>,
  ) {
    const { email, invitationId, squatterCookie } = squatted;
    expect((await accept(invitationId, squatterCookie)).statusCode).toBe(401);
    expect((await signIn(email)).statusCode).toBe(401);
    expect(await membershipsOf(email)).toHaveLength(0);
  }

  async function inviteEditor(email: string) {
    createdUserEmails.push(email);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: { email, role: "editor", employmentType: "in_house" },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ invitation: { id: string } }>().invitation.id;
  }

  async function membershipsOf(email: string) {
    return dbHandle.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(users.email, email)),
      );
  }

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "invitations-integration-test-secret-0123456789abcdef",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: captureEmail,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      domainConfig,
      sendEmail: captureEmail,
      redis,
      rateLimitMax: 500,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Invite Test Studio",
      slug: workspaceSlug,
      status: "active",
      payoutsEnabled: false,
    });

    await dbHandle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "Invite Test Client",
    });

    ownerUserId = generateId();
    await dbHandle.db.insert(users).values({
      id: ownerUserId,
      name: "Invite Owner",
      email: ownerEmail,
      emailVerified: true,
    });

    const ownerInviteId = generateId();
    await dbHandle.db.insert(invitations).values({
      id: ownerInviteId,
      workspaceId,
      email: ownerEmail,
      role: "agency_owner",
      status: "pending",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      inviterId: ownerUserId,
    });

    // Give owner a credential account by signing up a fresh seed user or setting password via signUpEmail
    // Wait: ownerUserId already exists in users, so create a second seed owner via signUpEmail + invite
    const seedOwnerEmail = `inv-seed-owner-${runTag}@example.com`;
    createdUserEmails.push(seedOwnerEmail);
    await dbHandle.db.insert(invitations).values({
      id: generateId(),
      workspaceId,
      email: seedOwnerEmail,
      role: "agency_owner",
      status: "pending",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      inviterId: ownerUserId,
    });

    ownerCookies = await signUpVerified(seedOwnerEmail, "Seed Owner");

    const [seedUser] = await dbHandle.db
      .select()
      .from(users)
      .where(eq(users.email, seedOwnerEmail))
      .limit(1);
    ownerUserId = seedUser!.id;

    await dbHandle.db.insert(workspaceMembers).values({
      id: generateId(),
      workspaceId,
      userId: ownerUserId,
      role: "agency_owner",
      employmentType: "in_house",
    });
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, createdUserEmails));
    const userIds = userRows.map((u) => u.id);

    await dbHandle.db
      .delete(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId));
    await dbHandle.db
      .delete(invitations)
      .where(eq(invitations.workspaceId, workspaceId));
    await dbHandle.db
      .delete(clients)
      .where(eq(clients.workspaceId, workspaceId));
    await dbHandle.db
      .delete(workspaces)
      .where(eq(workspaces.id, workspaceId));
    if (userIds.length > 0) {
      await dbHandle.db
        .delete(sessions)
        .where(inArray(sessions.userId, userIds));
      await dbHandle.db.delete(users).where(inArray(users.id, userIds));
    }
    await app.close();
    await redis.quit();
    await dbHandle.pool.end();
  });

  it("the public lookup shows an invitation only while it is pending; anything else is one 404", async () => {
    const lookup = (id: string) =>
      app.inject({ method: "GET", url: `/api/v1/invitations/${encodeURIComponent(id)}` });
    const pendingId = await inviteEditor(`inv-lookup-pending-${runTag}@example.com`);
    const pending = await lookup(pendingId);
    expect(pending.statusCode).toBe(200);
    expect(pending.json<{ invitation: { status: string } }>().invitation.status).toBe("pending");

    const states: Array<[string, Partial<typeof invitations.$inferInsert>]> = [
      ["canceled", { status: "canceled" }],
      ["accepted", { status: "accepted" }],
      ["rejected", { status: "rejected" }],
      ["expired", { expiresAt: new Date(Date.now() - 60_000) }],
    ];
    const bodies: string[] = [];
    for (const [label, change] of states) {
      const id = await inviteEditor(`inv-lookup-${label}-${runTag}@example.com`);
      await dbHandle.db.update(invitations).set(change).where(eq(invitations.id, id));
      const response = await lookup(id);
      expect(response.statusCode, label).toBe(404);
      bodies.push(response.body);
    }
    const unknown = await lookup("no-such-invitation");
    expect(unknown.statusCode).toBe(404);
    for (const body of bodies) expect(body).toBe(unknown.body);
    expect(unknown.json()).toEqual({ code: "INVITATION_NOT_FOUND", message: "Invitation not found." });
  });

  it("an unverified invitee has no session to accept with; the link signs them in and they accept", async () => {
    const email = `inv-unverified-${runTag}@example.com`;
    const invitationId = await inviteEditor(email);
    const backToInvite = `/accept-invite?id=${invitationId}`;
    const cookie = await signUp(email, "Unverified Invitee", backToInvite);

    expect(
      sentEmails.filter((e) => e.type === "verification" && e.to === email),
    ).toHaveLength(1);

    // Sign-in is refused until the address is verified, so there is no
    // session (the 403 EMAIL_UNVERIFIED on accept stays as a second line).
    const refused = await accept(invitationId, cookie);
    expect(refused.statusCode).toBe(401);
    expect(await membershipsOf(email)).toHaveLength(0);
    const [pending] = await dbHandle.db
      .select({ status: invitations.status })
      .from(invitations)
      .where(eq(invitations.id, invitationId));
    expect(pending?.status).toBe("pending");

    const session = await followVerificationLink(email, cookie, backToInvite);

    const accepted = await accept(invitationId, session);
    expect(accepted.statusCode).toBe(200);
    expect(await membershipsOf(email)).toHaveLength(1);
    // Verifying from the browser that signed up keeps its password.
    expect((await signIn(email)).statusCode).toBe(200);
  });

  it("strips a squatter's password and sessions when someone else opens the verification link", async () => {
    const email = `inv-squatted-${runTag}@example.com`;
    const invitationId = await inviteEditor(email);
    const squatterCookie = await signUp(email, "Squatter");

    // The mailbox owner opens the link in a browser with no session.
    const ownerOfMailbox = await followVerificationLink(email);

    // The squatter's still-unexpired session cookie stops working at once.
    expect((await accept(invitationId, squatterCookie)).statusCode).toBe(401);
    expect((await signIn(email)).statusCode).toBe(401);
    expect(await membershipsOf(email)).toHaveLength(0);

    expect((await accept(invitationId, ownerOfMailbox)).statusCode).toBe(200);
    expect((await accept(invitationId, squatterCookie)).statusCode).toBe(401);
  });

  it("refuses change-email, so an account cannot move itself to an invited address", async () => {
    const attackerEmail = `inv-mover-${runTag}@example.com`;
    const victimEmail = `inv-target-${runTag}@example.com`;
    createdUserEmails.push(attackerEmail);
    await inviteEditor(attackerEmail);
    const invitationId = await inviteEditor(victimEmail);
    const attacker = await signUp(attackerEmail, "Mover");

    // Unverified, the account has no session to ask with.
    const session = await followVerificationLink(attackerEmail, attacker);
    const changeAsVerified = () => postAuth("/change-email", { newEmail: victimEmail }, session);
    const mailBefore = sentEmails.length;
    const res = await changeAsVerified();
    expect(res.statusCode).toBe(400);
    expect(res.json<{ code: string }>().code).toBe("CHANGE_EMAIL_DISABLED");
    expect(sentEmails).toHaveLength(mailBefore);

    expect((await accept(invitationId, session)).statusCode).toBe(404);
    expect(await membershipsOf(victimEmail)).toHaveLength(0);
  });

  it("offers no other endpoint that changes an account's email or verified flag", async () => {
    const { email, invitationId, squatterCookie } = await squat("no-edit");
    const newEmail = `inv-no-edit-new-${runTag}@example.com`;
    // The squatter has no session at all.
    const noSession = await app.inject({ method: "GET", url: "/api/auth/get-session", headers: { cookie: squatterCookie } });
    expect(noSession.statusCode).toBe(200);
    expect(noSession.json()).toBeNull();
    // A signed-in, verified account tries each route instead.
    const otherEmail = `inv-no-edit-other-${runTag}@example.com`;
    await inviteEditor(otherEmail);
    const signedIn = await signUpVerified(otherEmail, "Other");

    const update = await postAuth("/update-user", { email: newEmail }, signedIn);
    expect(update.statusCode).toBe(400);
    expect(update.json<{ code: string }>().code).toBe("EMAIL_CAN_NOT_BE_UPDATED");

    // Accepted, but the flag is ignored.
    await postAuth("/update-user", { name: "Renamed", emailVerified: true }, signedIn);

    for (const [path, payload] of [
      ["/email-otp/request-email-change", { newEmail }],
      ["/email-otp/change-email", { newEmail, otp: "000000" }],
    ] as const) {
      expect((await postAuth(path, payload, signedIn)).statusCode).toBe(400);
    }

    const [row] = await dbHandle.db
      .select({ verified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email));
    expect(row?.verified).toBe(false);

    // Better Auth's own accept endpoint is off.
    const ownAccept = await postAuth(
      "/organization/accept-invitation",
      { invitationId },
      signedIn,
    );
    expect(ownAccept.statusCode).toBe(404);
    expect(await membershipsOf(email)).toHaveLength(0);
  });

  it("strips a squatter when the mailbox owner signs in with a magic link", async () => {
    const squatted = await squat("magic");
    const { email, invitationId } = squatted;

    expect((await postAuth("/sign-in/magic-link", { email })).statusCode).toBe(200);
    const url = new URL(lastEmail("magic_link", email)!.url!);
    const opened = await app.inject({
      method: "GET",
      url: `${url.pathname}${url.search}`,
    });
    const owner = extractCookies(opened.headers["set-cookie"]);

    await expectSquatterLockedOut(squatted);
    expect((await accept(invitationId, owner)).statusCode).toBe(200);
  });

  it("strips a squatter when the mailbox owner signs in with an emailed code", async () => {
    const squatted = await squat("otp-signin");
    const { email, invitationId } = squatted;

    const otp = await requestCode(email, "sign-in");
    const res = await postAuth("/sign-in/email-otp", { email, otp });
    expect(res.statusCode).toBe(200);

    await expectSquatterLockedOut(squatted);
    const owner = extractCookies(res.headers["set-cookie"]);
    expect((await accept(invitationId, owner)).statusCode).toBe(200);
  });

  it("strips a squatter when the mailbox owner verifies with an emailed code", async () => {
    const squatted = await squat("otp-verify");
    const { email, invitationId } = squatted;

    const otp = await requestCode(email, "email-verification");
    const res = await postAuth("/email-otp/verify-email", { email, otp });
    expect(res.statusCode).toBe(200);

    await expectSquatterLockedOut(squatted);
    const owner = extractCookies(res.headers["set-cookie"]);
    expect((await accept(invitationId, owner)).statusCode).toBe(200);
  });

  it("strips a squatter when the mailbox owner resets the password with an emailed code", async () => {
    const squatted = await squat("otp-reset");
    const { email } = squatted;

    const otp = await requestCode(email, "forget-password");
    const res = await postAuth("/email-otp/reset-password", {
      email,
      otp,
      password: "OwnerChosenPassword!456",
    });
    expect(res.statusCode).toBe(200);

    await expectSquatterLockedOut(squatted);
  });

  it("accepts invitations for every invitable role with the exact invited role", async () => {
    const roles = [
      "agency_owner",
      "project_manager",
      "editor",
      "scriptwriter",
      "client_reviewer",
    ] as const;

    for (const role of roles) {
      const email = `inv-${role}-${runTag}@example.com`;
      createdUserEmails.push(email);

      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/invitations",
        headers: {
          cookie: ownerCookies,
          "x-workspace-slug": workspaceSlug,
        },
        payload: {
          email,
          role,
          employmentType:
            role === "client_reviewer" ? "client_contact" : "in_house",
          ...(role === "client_reviewer" ? { clientId } : {}),
        },
      });
      expect(createRes.statusCode).toBe(201);
      const createdBody = createRes.json<{
        invitation: { id: string; role: string };
      }>();
      expect(createdBody.invitation.role).toBe(role);

      const inviteEmail = sentEmails.find((e) => e.to === email);
      expect(inviteEmail?.url).toBe(
        `http://${workspaceSlug}.localhost:3000/accept-invite?id=${createdBody.invitation.id}`,
      );

      const userCookies = await signUpVerified(email, `User ${role}`);

      const acceptRes = await app.inject({
        method: "POST",
        url: `/api/v1/invitations/${createdBody.invitation.id}/accept`,
        headers: { cookie: userCookies },
        payload: { consent: { granted: true, policyVersion: "2026-11" } },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json<{ role: string }>().role).toBe(role);

      const [userRow] = await dbHandle.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      const [memberRow] = await dbHandle.db
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, userRow!.id),
          ),
        )
        .limit(1);
      expect(memberRow?.role).toBe(role);

      const currentRes = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/current",
        headers: {
          cookie: userCookies,
          "x-workspace-slug": workspaceSlug,
        },
      });
      expect(currentRes.statusCode).toBe(200);
      expect(
        currentRes.json<{ actor: { role: string } }>().actor.role,
      ).toBe(role);
    }
  });

  it("answers a signed-in user who is not the invitee with the same 404 as an unknown id, whatever became of the invitation", async () => {
    const targetEmail = `inv-wrong-target-${runTag}@example.com`;
    const pendingId = await inviteEditor(targetEmail);

    // Another person's invitation in every state a status answer could leak.
    const stateOf = async (status: string, expiresAt: Date) => {
      const id = generateId();
      await dbHandle.db.insert(invitations).values({
        id,
        workspaceId,
        email: `inv-wrong-${status}-${id}@example.com`,
        role: "editor",
        status: status as "pending",
        expiresAt,
        inviterId: ownerUserId,
      });
      return id;
    };
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const past = new Date(Date.now() - 60 * 1000);
    const others = [
      pendingId,
      await stateOf("accepted", future),
      await stateOf("canceled", future),
      await stateOf("pending", past),
      await stateOf("canceled", past),
    ];

    const unknown = await accept(`no-such-invitation-${runTag}`, ownerCookies);
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json<{ code: string }>().code).toBe("INVITATION_NOT_FOUND");

    for (const id of others) {
      const res = await accept(id, ownerCookies);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual(unknown.json());
    }

    const [invRow] = await dbHandle.db
      .select()
      .from(invitations)
      .where(eq(invitations.id, pendingId))
      .limit(1);
    expect(invRow?.status).toBe("pending");
  });

  it("rejects invites for existing workspace members (role changes happen only on /team with audit log)", async () => {
    const existingEmail = `inv-existing-${runTag}@example.com`;
    createdUserEmails.push(existingEmail);

    // First invite as project_manager and sign up
    const firstCreate = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: {
        cookie: ownerCookies,
        "x-workspace-slug": workspaceSlug,
      },
      payload: {
        email: existingEmail,
        role: "project_manager",
        employmentType: "in_house",
      },
    });
    expect(firstCreate.statusCode).toBe(201);
    const firstInvId =
      firstCreate.json<{ invitation: { id: string } }>().invitation.id;

    const existingCookies = await signUpVerified(existingEmail, "Existing User");

    const firstAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${firstInvId}/accept`,
      headers: { cookie: existingCookies },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(firstAccept.statusCode).toBe(200);
    const memberId = firstAccept.json<{ memberId: string }>().memberId;

    // Re-inviting an existing member must be rejected at creation (409)
    const secondCreate = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: {
        cookie: ownerCookies,
        "x-workspace-slug": workspaceSlug,
      },
      payload: {
        email: existingEmail,
        role: "editor",
        employmentType: "freelancer",
      },
    });
    expect(secondCreate.statusCode).toBe(409);
    expect(secondCreate.json<{ code: string }>().code).toBe(
      "ALREADY_WORKSPACE_MEMBER",
    );

    // Even if a pending invite exists in DB, accepting it as an existing member is also rejected (409)
    const secondInvId = generateId();
    await dbHandle.db.insert(invitations).values({
      id: secondInvId,
      workspaceId,
      email: existingEmail,
      role: "editor",
      status: "pending",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      inviterId: ownerUserId,
    });

    const signInRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: existingEmail, password },
    });
    expect(signInRes.statusCode).toBe(200);
    const reSignInCookies = extractCookies(signInRes.headers["set-cookie"]);

    const secondAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${secondInvId}/accept`,
      headers: { cookie: reSignInCookies },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(secondAccept.statusCode).toBe(409);
    expect(secondAccept.json<{ code: string }>().code).toBe(
      "ALREADY_WORKSPACE_MEMBER",
    );

    const currentRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: {
        cookie: reSignInCookies,
        "x-workspace-slug": workspaceSlug,
      },
    });
    expect(currentRes.statusCode).toBe(200);
    expect(currentRes.json<{ actor: { role: string } }>().actor.role).toBe(
      "project_manager",
    );

    // Role change happens only via /team (PATCH /members/:memberId/role) with audit log
    const rolePatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/members/${memberId}/role`,
      headers: {
        cookie: ownerCookies,
        "x-workspace-slug": workspaceSlug,
      },
      payload: { role: "editor", employmentType: "freelancer" },
    });
    expect(rolePatch.statusCode).toBe(200);

    const [auditRow] = await dbHandle.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.workspaceId, workspaceId),
          eq(auditLogs.targetId, memberId),
          eq(auditLogs.action, "member.role_updated"),
        ),
      )
      .limit(1);
    expect(auditRow).toBeDefined();
  });

  it("rejects reused invitations with 409 and expired invitations with 410", async () => {
    const reuseEmail = `inv-reuse-${runTag}@example.com`;
    const expiredEmail = `inv-expired-${runTag}@example.com`;
    createdUserEmails.push(reuseEmail, expiredEmail);

    const createReuse = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: {
        cookie: ownerCookies,
        "x-workspace-slug": workspaceSlug,
      },
      payload: {
        email: reuseEmail,
        role: "editor",
        employmentType: "in_house",
      },
    });
    expect(createReuse.statusCode).toBe(201);
    const reuseInvId =
      createReuse.json<{ invitation: { id: string } }>().invitation.id;

    const reuseCookies = await signUpVerified(reuseEmail, "Reuse User");

    const firstAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${reuseInvId}/accept`,
      headers: { cookie: reuseCookies },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(firstAccept.statusCode).toBe(200);

    const secondAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${reuseInvId}/accept`,
      headers: { cookie: reuseCookies },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(secondAccept.statusCode).toBe(409);
    expect(secondAccept.json<{ code: string }>().code).toBe(
      "INVITATION_NOT_PENDING",
    );

    // Expired invite: insert an active invite to allow signUp, then expire it before accept
    const expiredInvId = generateId();
    await dbHandle.db.insert(invitations).values({
      id: expiredInvId,
      workspaceId,
      email: expiredEmail,
      role: "scriptwriter",
      status: "pending",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      inviterId: ownerUserId,
    });

    const expiredCookies = await signUpVerified(expiredEmail, "Expired User");

    await dbHandle.db
      .update(invitations)
      .set({ expiresAt: new Date(Date.now() - 60 * 1000) })
      .where(eq(invitations.id, expiredInvId));

    const acceptExpired = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${expiredInvId}/accept`,
      headers: { cookie: expiredCookies },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(acceptExpired.statusCode).toBe(410);
    expect(acceptExpired.json<{ code: string }>().code).toBe(
      "INVITATION_EXPIRED",
    );
  });

  it("keeps one pending invite per address, and cancels the pending one on member removal", async () => {
    const multiEmail = `inv-multi-${runTag}@example.com`;
    createdUserEmails.push(multiEmail);

    const inv1Id = generateId();
    const inv2Id = generateId();
    const exp = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await dbHandle.db.insert(invitations).values({
      id: inv1Id,
      workspaceId,
      email: multiEmail,
      role: "editor",
      status: "pending",
      expiresAt: exp,
      inviterId: ownerUserId,
    });
    // A second pending row for the address (any letter case) is refused by the database (0019).
    await expect(
      dbHandle.db.insert(invitations).values({
        id: inv2Id,
        workspaceId,
        email: multiEmail.toUpperCase(),
        role: "scriptwriter",
        status: "pending",
        expiresAt: exp,
        inviterId: ownerUserId,
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });

    const multiCookies = await signUpVerified(multiEmail, "Multi Invite");

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${inv1Id}/accept`,
      headers: { cookie: multiCookies },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(acceptRes.statusCode).toBe(200);
    const memberId = acceptRes.json<{ memberId: string }>().memberId;


    // Create a fresh pending invite for multiEmail, then remove the member -> must cancel pending invite
    const inv3Id = generateId();
    await dbHandle.db.insert(invitations).values({
      id: inv3Id,
      workspaceId,
      email: multiEmail,
      role: "editor",
      status: "pending",
      expiresAt: exp,
      inviterId: ownerUserId,
    });

    const removeRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/members/${memberId}`,
      headers: {
        cookie: ownerCookies,
        "x-workspace-slug": workspaceSlug,
      },
    });
    expect(removeRes.statusCode).toBe(200);

    const [inv3AfterRemove] = await dbHandle.db
      .select()
      .from(invitations)
      .where(eq(invitations.id, inv3Id))
      .limit(1);
    expect(inv3AfterRemove?.status).toBe("canceled");
  });

  // ---- A9.1: accept takes turns with itself, member removal and account deletion ----

  const RACE_LOOPS = 8;

  /** A fresh invitee with a verified session and a pending editor invitation. */
  async function invitedSession(label: string) {
    const email = `inv-${label}-${generateId()}@example.com`;
    const id = await inviteEditor(email);
    const cookie = await signUpVerified(email, label);
    const [user] = await dbHandle.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    return { email, id, cookie, userId: user!.id };
  }

  function statusOf(id: string) {
    return dbHandle.db
      .select({ status: invitations.status })
      .from(invitations)
      .where(eq(invitations.id, id))
      .limit(1)
      .then((rows) => rows[0]?.status);
  }

  function membersOfUser(userId: string) {
    return dbHandle.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  }

  async function acceptedAuditRows(invitationId: string) {
    const rows = await dbHandle.db
      .select({ metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, "member.invitation_accepted")));
    return rows.filter((row) => (row.metadata as { invitationId?: string }).invitationId === invitationId);
  }

  it("two parallel accepts of one invitation by the same session: one 200, one 409, one member, never a 500", async () => {
    for (let i = 0; i < RACE_LOOPS; i++) {
      const invitee = await invitedSession(`double-${i}`);
      const results = await Promise.all([accept(invitee.id, invitee.cookie), accept(invitee.id, invitee.cookie)]);
      const codes = results.map((res) => res.statusCode).sort();
      expect(codes).toEqual([200, 409]);
      const loser = results.find((res) => res.statusCode === 409)!;
      expect(loser.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");
      expect(await membersOfUser(invitee.userId)).toHaveLength(1);
      expect(await acceptedAuditRows(invitee.id)).toHaveLength(1);
      expect(await statusOf(invitee.id)).toBe("accepted");
    }
  }, 120_000);

  it("nobody joins a workspace that is locked; the invitation waits, and the refusal does not speak of money", async () => {
    const invitee = await invitedSession("locked");
    const setStatus = (status: "active" | "read_only") =>
      dbHandle.db.update(workspaces).set({ status, lockSource: status === "active" ? null : "overdue" }).where(eq(workspaces.id, workspaceId));
    await setStatus("read_only");
    try {
      const refused = await accept(invitee.id, invitee.cookie);
      expect([refused.statusCode, refused.json<{ code: string }>().code]).toEqual([403, "WORKSPACE_READ_ONLY"]);
      expect(refused.body).not.toMatch(/bill|invoice|pay|overdue|grace|money/i);
      expect(await membersOfUser(invitee.userId)).toEqual([]);
      expect(await statusOf(invitee.id)).toBe("pending");
    } finally {
      await setStatus("active");
    }
    expect((await accept(invitee.id, invitee.cookie)).statusCode).toBe(200);
  });

  it("a stale accept answers 409 INVITATION_NOT_PENDING even when the invitation has also expired", async () => {
    const invitee = await invitedSession("stale-expired");
    expect((await accept(invitee.id, invitee.cookie)).statusCode).toBe(200);
    await dbHandle.db
      .update(invitations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(invitations.id, invitee.id));
    const again = await accept(invitee.id, invitee.cookie);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");

    const canceled = await invitedSession("canceled-expired");
    await dbHandle.db
      .update(invitations)
      .set({ status: "canceled", expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(invitations.id, canceled.id));
    const res = await accept(canceled.id, canceled.cookie);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");
  });

  it("a member removal racing an accept by the same user ends cleanly: no 500, no deadlock, no member left", async () => {
    for (let i = 0; i < RACE_LOOPS; i++) {
      const invitee = await invitedSession(`removal-${i}`);
      const first = await accept(invitee.id, invitee.cookie);
      expect(first.statusCode).toBe(200);
      const memberId = first.json<{ memberId: string }>().memberId;
      // A newer invitation to the same address, sent after the first was accepted.
      const second = generateId();
      await dbHandle.db.insert(invitations).values({
        id: second,
        workspaceId,
        email: invitee.email,
        role: "scriptwriter",
        status: "pending",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        inviterId: ownerUserId,
      });

      const [removal, again] = await Promise.all([
        app.inject({
          method: "DELETE",
          url: `/api/v1/workspace/members/${memberId}`,
          headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
        }),
        accept(second, invitee.cookie),
      ]);
      expect(removal.statusCode).toBe(200);
      // The accept either still saw the member or found the invitation withdrawn by the removal.
      expect(again.statusCode).toBe(409);
      expect(["ALREADY_WORKSPACE_MEMBER", "INVITATION_NOT_PENDING"]).toContain(
        again.json<{ code: string }>().code,
      );
      expect(await membersOfUser(invitee.userId)).toHaveLength(0);
      expect(await statusOf(second)).toBe("canceled");
    }
  }, 120_000);

  /** Anonymises the account the way DELETE /me does, in a transaction the test holds open. */
  async function holdAccountDeletion(userId: string) {
    const client = await dbHandle.pool.connect();
    await client.query("BEGIN");
    await client.query(
      `UPDATE users SET name = 'Deleted User', email = $2, email_verified = false, deleted_at = now() WHERE id = $1`,
      [userId, `deleted-${userId}@anonymized.invalid`],
    );
    return {
      commit: async () => {
        await client.query("COMMIT");
        client.release();
      },
    };
  }

  it("an accept that waits for an account deletion to commit answers 401 and leaves no member row", async () => {
    const invitee = await invitedSession("deleted-while-accepting");
    const deletion = await holdAccountDeletion(invitee.userId);
    const pending = accept(invitee.id, invitee.cookie);
    const early = await Promise.race([
      pending.then(() => "answered"),
      new Promise<string>((resolve) => setTimeout(() => resolve("waiting"), 700)),
    ]);
    // The deletion has not committed: the accept must wait on the account row, not answer.
    expect(early).toBe("waiting");
    await deletion.commit();
    const res = await pending;
    expect(res.statusCode).toBe(401);
    expect(res.json<{ code: string }>().code).toBe("UNAUTHORIZED");
    expect(await membersOfUser(invitee.userId)).toHaveLength(0);
    expect(await statusOf(invitee.id)).toBe("pending");
  });

  it("an accept racing DELETE /me never answers 500 and never leaves a member for an account it refused", async () => {
    for (let i = 0; i < RACE_LOOPS; i++) {
      const invitee = await invitedSession(`delete-me-${i}`);
      const [accepted, deleted] = await Promise.all([
        accept(invitee.id, invitee.cookie),
        app.inject({ method: "DELETE", url: "/api/v1/me", headers: { cookie: invitee.cookie } }),
      ]);
      expect(deleted.statusCode).toBe(200);
      expect([200, 401]).toContain(accepted.statusCode);
      const members = await membersOfUser(invitee.userId);
      if (accepted.statusCode === 401) {
        expect(accepted.json<{ code: string }>().code).toBe("UNAUTHORIZED");
        expect(members).toHaveLength(0);
        expect(await statusOf(invitee.id)).toBe("pending");
      } else {
        expect(members).toHaveLength(1);
        expect(await statusOf(invitee.id)).toBe("accepted");
      }
    }
  }, 120_000);

  function cancelInvitation(id: string) {
    return app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/invitations/${id}`,
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
    });
  }

  function sendInvitation(email: string) {
    return app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
      payload: { email, role: "editor", employmentType: "in_house" },
    });
  }

  async function cancelAuditRows(invitationId: string) {
    const rows = await dbHandle.db
      .select({ targetId: auditLogs.targetId })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.action, "member.invitation_canceled")));
    return rows.filter((row) => row.targetId === invitationId);
  }

  it("cancel of an accepted or already canceled invitation answers 409 and changes nothing", async () => {
    const invitee = await invitedSession("cancel-accepted");
    expect((await accept(invitee.id, invitee.cookie)).statusCode).toBe(200);
    const res = await cancelInvitation(invitee.id);
    expect(res.statusCode).toBe(409);
    expect(res.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");
    expect(await statusOf(invitee.id)).toBe("accepted");
    expect(await cancelAuditRows(invitee.id)).toHaveLength(0);

    const pendingId = await inviteEditor(`inv-cancel-twice-${generateId()}@example.com`);
    expect((await cancelInvitation(pendingId)).statusCode).toBe(200);
    const again = await cancelInvitation(pendingId);
    expect(again.statusCode).toBe(409);
    expect(again.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");
    expect(await cancelAuditRows(pendingId)).toHaveLength(1);

    const unknown = await cancelInvitation(`no-such-${generateId()}`);
    expect(unknown.statusCode).toBe(404);
  });

  it("accept and cancel in parallel: one wins, the other gets 409, never a member from a withdrawn invitation", async () => {
    for (let i = 0; i < RACE_LOOPS; i++) {
      const invitee = await invitedSession(`accept-cancel-${i}`);
      const [accepted, canceled] = await Promise.all([
        accept(invitee.id, invitee.cookie),
        cancelInvitation(invitee.id),
      ]);
      const members = await membersOfUser(invitee.userId);
      if (accepted.statusCode === 200) {
        expect(canceled.statusCode).toBe(409);
        expect(canceled.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");
        expect(await statusOf(invitee.id)).toBe("accepted");
        expect(members).toHaveLength(1);
        expect(await cancelAuditRows(invitee.id)).toHaveLength(0);
      } else {
        expect(accepted.statusCode).toBe(409);
        expect(accepted.json<{ code: string }>().code).toBe("INVITATION_NOT_PENDING");
        expect(canceled.statusCode).toBe(200);
        expect(await statusOf(invitee.id)).toBe("canceled");
        expect(members).toHaveLength(0);
        expect(await cancelAuditRows(invitee.id)).toHaveLength(1);
      }
    }
  }, 120_000);

  it("two sends in parallel to one address leave exactly one pending invitation, whatever the letter case", async () => {
    for (let i = 0; i < RACE_LOOPS; i++) {
      const local = `inv-send-race-${i}-${generateId()}`;
      createdUserEmails.push(`${local}@example.com`);
      const results = await Promise.all([
        sendInvitation(`${local}@example.com`),
        sendInvitation(`${local.toUpperCase()}@Example.com`),
      ]);
      for (const res of results) {
        expect([201, 409]).toContain(res.statusCode);
        if (res.statusCode === 409) {
          expect(res.json<{ code: string }>().code).toBe("INVITATION_SEND_CONFLICT");
        }
      }
      expect(results.some((res) => res.statusCode === 201)).toBe(true);
      const rows = await dbHandle.db
        .select({ id: invitations.id, status: invitations.status, email: invitations.email })
        .from(invitations)
        .where(and(eq(invitations.workspaceId, workspaceId), sql`lower(${invitations.email}) = ${`${local}@example.com`}`));
      expect(rows.filter((row) => row.status === "pending")).toHaveLength(1);
      // Every send that answered 201 either holds the pending row or was replaced by the other.
      expect(rows.length).toBe(results.filter((res) => res.statusCode === 201).length);
    }
  }, 120_000);

  it("a resend in another letter case replaces the pending invitation", async () => {
    const email = `inv-resend-case-${generateId()}@example.com`;
    const first = await inviteEditor(email);
    const res = await sendInvitation(email.toUpperCase().replace("@EXAMPLE.COM", "@example.com"));
    expect(res.statusCode).toBe(201);
    expect(await statusOf(first)).toBe("canceled");
    expect(await statusOf(res.json<{ invitation: { id: string } }>().invitation.id)).toBe("pending");
  });

  it("prevents demoting or removing the last agency_owner of a workspace", async () => {
    const isolatedWsId = `ws-last-owner-${runTag}`;
    const isolatedSlug = `last-owner-${runTag}`;
    const soloOwnerEmail = `solo-owner-${runTag}@example.com`;
    createdUserEmails.push(soloOwnerEmail);

    await dbHandle.db.insert(workspaces).values({
      id: isolatedWsId,
      name: "Solo Owner Studio",
      slug: isolatedSlug,
      status: "active",
      payoutsEnabled: false,
    });

    await dbHandle.db.insert(invitations).values({
      id: generateId(),
      workspaceId: isolatedWsId,
      email: soloOwnerEmail,
      role: "agency_owner",
      status: "pending",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      inviterId: ownerUserId,
    });

    const soloCookies = await signUpVerified(soloOwnerEmail, "Solo Owner");

    const [soloUser] = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, soloOwnerEmail))
      .limit(1);

    const soloMemberId = generateId();
    await dbHandle.db.insert(workspaceMembers).values({
      id: soloMemberId,
      workspaceId: isolatedWsId,
      userId: soloUser!.id,
      role: "agency_owner",
      employmentType: "in_house",
    });

    const demoteRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/members/${soloMemberId}/role`,
      headers: { cookie: soloCookies, "x-workspace-slug": isolatedSlug },
      payload: { role: "project_manager" },
    });
    expect(demoteRes.statusCode).toBe(409);
    expect(demoteRes.json<{ code: string }>().code).toBe(
      "LAST_OWNER_PROTECTED",
    );

    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspace/members/${soloMemberId}`,
      headers: { cookie: soloCookies, "x-workspace-slug": isolatedSlug },
    });
    expect(deleteRes.statusCode).toBe(409);
    expect(deleteRes.json<{ code: string }>().code).toBe(
      "LAST_OWNER_PROTECTED",
    );

    await dbHandle.db
      .delete(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, isolatedWsId));
    await dbHandle.db
      .delete(invitations)
      .where(eq(invitations.workspaceId, isolatedWsId));
    await dbHandle.db
      .delete(workspaces)
      .where(eq(workspaces.id, isolatedWsId));
  });

  it("returns 403 for editor and scriptwriter on workload CSV export and studio-wide workload", async () => {
    for (const role of ["editor", "scriptwriter"] as const) {
      const email = `wl-rbac-${role}-${runTag}@example.com`;
      createdUserEmails.push(email);

      const createInv = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/invitations",
        headers: { cookie: ownerCookies, "x-workspace-slug": workspaceSlug },
        payload: { email, role, employmentType: "in_house" },
      });
      expect(createInv.statusCode).toBe(201);
      const invId = createInv.json<{ invitation: { id: string } }>().invitation.id;

      const userCookies = await signUpVerified(email, `WL ${role}`);

      const accept = await app.inject({
        method: "POST",
        url: `/api/v1/invitations/${invId}/accept`,
        headers: { cookie: userCookies },
        payload: { consent: { granted: true, policyVersion: "2026-11" } },
      });
      expect(accept.statusCode).toBe(200);

      // Studio-wide workload (default & myProjectsOnly=false) -> 403
      const studioWorkload = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/workload",
        headers: { cookie: userCookies, "x-workspace-slug": workspaceSlug },
      });
      expect(studioWorkload.statusCode).toBe(403);

      const studioWorkloadExplicit = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/workload?myProjectsOnly=false",
        headers: { cookie: userCookies, "x-workspace-slug": workspaceSlug },
      });
      expect(studioWorkloadExplicit.statusCode).toBe(403);

      // Workload CSV export -> 403
      const csvExport = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/workload/export.csv?myProjectsOnly=true",
        headers: { cookie: userCookies, "x-workspace-slug": workspaceSlug },
      });
      expect(csvExport.statusCode).toBe(403);

      // Scoped workload (myProjectsOnly=true) -> 200 and only includes self
      const scopedWorkload = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/workload?myProjectsOnly=true",
        headers: { cookie: userCookies, "x-workspace-slug": workspaceSlug },
      });
      expect(scopedWorkload.statusCode).toBe(200);
      const editorsList = scopedWorkload.json<{ editors: Array<{ email: string }> }>().editors;
      expect(editorsList.every((e) => e.email === email)).toBe(true);
    }
  });
});
