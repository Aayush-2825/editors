import { createHmac } from "node:crypto";
import { createAuth, createRedisClient, type SendAuthEmailFn } from "@repo/auth";
import {
  accounts,
  auditLogs,
  createDb,
  eq,
  projects,
  generateId,
  inArray,
  invitations,
  sessions,
  sql,
  users,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import type { AuthEmailPayload } from "@repo/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";
import { createWorkspaceSlugCache } from "./services/workspace-cache.js";

const DATABASE_URL =
  testDatabaseUrls().runtime;
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const TEST_SECRET = "test-better-auth-secret-minimum-32-chars-long";

const runTag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return "";
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

function decodeBase32(base32: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = base32.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of cleaned) {
    const idx = alphabet.indexOf(char);
    if (idx === -1) {
      throw new Error(`Invalid base32 character: ${char}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(totpUri: string, periodSeconds = 30, digits = 6): string {
  const parsed = new URL(totpUri);
  const secretParam = parsed.searchParams.get("secret");
  if (!secretParam) {
    throw new Error("TOTP URI missing secret parameter");
  }
  const key = decodeBase32(secretParam);
  const counter = Math.floor(Date.now() / 1000 / periodSeconds);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const digest = createHmac("sha1", key).update(counterBuf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);

  const otp = binary % 10 ** digits;
  return String(otp).padStart(digits, "0");
}

describe("apps/api Phase 1 integration tests (Postgres + Redis + Better Auth)", () => {
  const dbHandle = createDb(DATABASE_URL);
  /** `app_runtime` cannot delete audit rows, so cleanup runs as `app_migrator`. */
  const cleanupHandle = createDb(testDatabaseUrls().migrator);
  const redis = createRedisClient(REDIS_URL);
  const sentEmails: AuthEmailPayload[] = [];
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  const domainConfig: DomainConfig = {
    nodeEnv: "development",
    rootDomain: "localhost",
    appDomain: "app.localhost",
    apiDomain: "api.localhost",
    realtimeDomain: "ws.localhost",
    appUrl: "http://localhost:3000",
    apiUrl: "http://localhost:4000",
  };

  let app: FastifyInstance;

  const slugA = `acme-${runTag}`;
  const slugB = `beta-${runTag}`;
  const platformAdminEmail = `padmin-${runTag}@studio.test`;
  const ownerAEmail = `owner-a-${runTag}@studio.test`;
  const pmAEmail = `pm-a-${runTag}@studio.test`;
  const editorAEmail = `editor-a-${runTag}@studio.test`;
  const scriptAEmail = `script-a-${runTag}@studio.test`;
  const clientRevEmail = `client-rev-${runTag}@client.test`;
  const outsiderEmail = `outsider-${runTag}@evil.test`;
  const password = "SuperStrongPassword#2026";

  let platformCookie = "";
  let ownerACookie = "";
  let pmACookie = "";
  let editorACookie = "";
  let scriptACookie = "";
  let clientRevCookie = "";
  let outsiderCookie = "";

  let workspaceAId = "";
  let workspaceBId = "";
  let clientAId = "";
  let editorMemberId = "";
  let pmMemberId = "";
  let ownerAMemberId = "";
  let clientRevMemberId = "";
  let ownerAUserId = "";
  let editorUserId = "";
  let outsiderUserId = "";

  async function signUpAndSignInWithInvite(email: string, name: string): Promise<{
    cookie: string;
    userId: string;
  }> {
    // Sign-up names the invitation it answers (A9).
    const [invitation] = await dbHandle.db
      .select({ id: invitations.id })
      .from(invitations)
      .where(eq(invitations.email, email))
      .limit(1);
    const signUpRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email, password, name, invitationId: invitation?.id },
    });
    expect(signUpRes.statusCode).toBe(200);
    const signUpBody = signUpRes.json() as { token: string | null; user: { id: string } };
    createdUserIds.push(signUpBody.user.id);
    // Invite-only sign-up does not sign in; its cookie is the sign-up proof.
    expect(signUpBody.token).toBeNull();

    const cookie = extractCookies(signUpRes.headers["set-cookie"]);

    // Accepting an invitation requires a verified email: open the emailed link.
    const verification = [...sentEmails].reverse().find(
      (payload) => payload.type === "verification" && payload.to === email,
    );
    const link = new URL((verification as { url: string }).url);
    const verifyRes = await app.inject({
      method: "GET",
      url: `${link.pathname}${link.search}`,
      headers: { cookie },
    });
    expect(verifyRes.statusCode).toBe(302);

    const signInRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email, password },
    });
    expect(signInRes.statusCode).toBe(200);
    return {
      cookie: extractCookies(signInRes.headers["set-cookie"]),
      userId: signUpBody.user.id,
    };
  }

  beforeAll(async () => {
    const workspaceCache = createWorkspaceSlugCache(dbHandle.db, redis);
    const sendEmail: SendAuthEmailFn = async (payload) => {
      sentEmails.push(payload);
    };

    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: TEST_SECRET,
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      appDomain: "app.localhost",
      realtimeDomain: "ws.localhost",
      nodeEnv: "development",
      sendEmail,
      isActiveWorkspaceSlug: workspaceCache.isActive,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      redis,
      domainConfig,
      workspaceCache,
      sendEmail,
      checkPostgres: async () => {
        await dbHandle.db.execute(sql`SELECT 1`);
      },
      checkRedis: async () => {
        const pong = await redis.ping();
        if (pong !== "PONG") throw new Error("Redis ping failed");
      },
      rateLimitMax: 1000,
    });

    // Bootstrap platformAdmin & outsider directly in DB (bypassing invite-only public sign-up)
    const ctx = await auth.$context;
    const hashed = await ctx.password.hash(password);

    const pUserId = generateId();
    createdUserIds.push(pUserId);
    await dbHandle.db.insert(users).values({
      id: pUserId,
      email: platformAdminEmail,
      name: "Platform Admin",
      emailVerified: true,
      isPlatformAdmin: true,
    });
    await dbHandle.db.insert(accounts).values({
      id: generateId(),
      userId: pUserId,
      providerId: "credential",
      accountId: pUserId,
      password: hashed,
    });

    const outUserId = generateId();
    outsiderUserId = outUserId;
    createdUserIds.push(outUserId);
    await dbHandle.db.insert(users).values({
      id: outUserId,
      email: outsiderEmail,
      name: "Outsider User",
      emailVerified: true,
      isPlatformAdmin: false,
    });
    await dbHandle.db.insert(accounts).values({
      id: generateId(),
      userId: outUserId,
      providerId: "credential",
      accountId: outUserId,
      password: hashed,
    });

    const pSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: platformAdminEmail, password },
    });
    expect(pSignIn.statusCode).toBe(200);
    platformCookie = extractCookies(pSignIn.headers["set-cookie"]);
    expect(platformCookie).toContain("better-auth.session_token=");

    const outSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: outsiderEmail, password },
    });
    expect(outSignIn.statusCode).toBe(200);
    outsiderCookie = extractCookies(outSignIn.headers["set-cookie"]);
  });

  afterAll(async () => {
    if (createdWorkspaceIds.length > 0) {
      await cleanupHandle.db
        .delete(auditLogs)
        .where(inArray(auditLogs.workspaceId, createdWorkspaceIds));
      await dbHandle.db
        .delete(workspaces)
        .where(inArray(workspaces.id, createdWorkspaceIds));
    }
    if (createdUserIds.length > 0) {
      await cleanupHandle.db
        .delete(auditLogs)
        .where(inArray(auditLogs.actorUserId, createdUserIds));
      await dbHandle.db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await app?.close();
    await redis.quit();
    await dbHandle.close();
    await cleanupHandle.close();
  });

  it("serves /health, /ready, security headers, and enforces invite-only public signup block", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: "ok", service: "api" });
    expect(health.headers["x-content-type-options"]).toBe("nosniff");

    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({
      status: "ok",
      postgres: "ok",
      redis: "ok",
    });

    const publicSignUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: "http://localhost:3000" },
      payload: {
        email: `uninvited-${runTag}@example.com`,
        password,
        name: "Uninvited",
      },
    });
    expect(publicSignUp.statusCode).toBe(403);
    expect(publicSignUp.json()).toMatchObject({ code: "INVITE_REQUIRED" });
  });

  it("provisions workspaces via platform_admin, validates Caddy allow-domain & CORS, and onboards owner via invite", async () => {
    // Non-admin blocked from platform admin routes
    const denied = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces",
      headers: { cookie: outsiderCookie },
      payload: {
        name: "Unauthorized Agency",
        slug: `unauth-${runTag}`,
        ownerEmail: outsiderEmail,
        ownerName: "Outsider",
      },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ code: "PLATFORM_ADMIN_REQUIRED" });

    // Platform admin creates Workspace A and Workspace B
    const createA = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces",
      headers: { cookie: platformCookie },
      payload: {
        name: "Acme Films",
        slug: slugA,
        ownerEmail: ownerAEmail,
        ownerName: "Owner A",
        setupFeeStatus: "paid",
        payoutsEnabled: true,
      },
    });
    expect(createA.statusCode).toBe(201);
    const bodyA = createA.json() as {
      workspace: { id: string; slug: string; payoutsEnabled: boolean; setupFeeStatus: string };
      ownerInvitation: { id: string };
    };
    workspaceAId = bodyA.workspace.id;
    createdWorkspaceIds.push(workspaceAId);
    expect(bodyA.workspace.payoutsEnabled).toBe(true);
    expect(bodyA.workspace.setupFeeStatus).toBe("paid");
    expect(
      sentEmails.some(
        (e) => e.type === "workspace_invitation" && e.to === ownerAEmail,
      ),
    ).toBe(true);

    const createB = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces",
      headers: { cookie: platformCookie },
      payload: {
        name: "Beta Productions",
        slug: slugB,
        ownerEmail: `owner-b-${runTag}@studio.test`,
        ownerName: "Owner B",
      },
    });
    expect(createB.statusCode).toBe(201);
    workspaceBId = (createB.json() as { workspace: { id: string } }).workspace.id;
    createdWorkspaceIds.push(workspaceBId);

    // Caddy allow-domain checks
    const caddyActive = await app.inject({
      method: "GET",
      url: `/internal/caddy/allow-domain?domain=${slugA}.localhost`,
    });
    expect(caddyActive.statusCode).toBe(200);
    expect(caddyActive.json()).toMatchObject({ allowed: true, slug: slugA });

    const caddyUnknown = await app.inject({
      method: "GET",
      url: "/internal/caddy/allow-domain?domain=nonexistent-ws.localhost",
    });
    expect(caddyUnknown.statusCode).toBe(403);

    // CORS allows active tenant origin and rejects evil origin
    const corsOk = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: `http://${slugA}.localhost:3000` },
    });
    expect(corsOk.headers["access-control-allow-origin"]).toBe(
      `http://${slugA}.localhost:3000`,
    );
    expect(corsOk.headers["access-control-allow-credentials"]).toBe("true");

    const corsBad = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example.com" },
    });
    expect(corsBad.headers["access-control-allow-origin"]).toBeUndefined();

    // Owner A signs up (allowed because of pending invite) and accepts invite
    const ownerAuth = await signUpAndSignInWithInvite(ownerAEmail, "Owner A");
    ownerACookie = ownerAuth.cookie;
    ownerAUserId = ownerAuth.userId;

    const acceptOwner = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${bodyA.ownerInvitation.id}/accept`,
      headers: { cookie: ownerACookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(acceptOwner.statusCode).toBe(200);
    const acceptData = acceptOwner.json() as { role: string; memberId: string };
    expect(acceptData.role).toBe("agency_owner");
    ownerAMemberId = acceptData.memberId;
  });

  it("enforces 6-role RBAC across team + client_reviewer invites, role updates, and audit logs", async () => {
    // Owner creates a Client record
    const clientRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/clients",
      headers: {
        cookie: ownerACookie,
        "x-workspace-slug": slugA,
      },
      payload: {
        name: "Northstar Brand",
        company: "Northstar Inc",
        contactEmail: clientRevEmail,
      },
    });
    expect(clientRes.statusCode).toBe(201);
    clientAId = (clientRes.json() as { client: { id: string } }).client.id;

    // Client access can only be granted on projects that exist in this workspace.
    const [workspaceA] = await dbHandle.db.select().from(workspaces).where(eq(workspaces.slug, slugA));
    await dbHandle.db.insert(projects).values(
      ["proj-alpha", "proj-beta"].map((id) => ({ id, workspaceId: workspaceA!.id, name: id })),
    );

    // Owner invites PM, Editor, Scriptwriter, and client_reviewer
    const inviteRole = async (
      email: string,
      role: string,
      extra: Record<string, unknown> = {},
    ) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/invitations",
        headers: {
          cookie: ownerACookie,
          "x-workspace-slug": slugA,
        },
        payload: { email, role, ...extra },
      });
      expect(res.statusCode).toBe(201);
      return (res.json() as { invitation: { id: string } }).invitation.id;
    };

    const pmInviteId = await inviteRole(pmAEmail, "project_manager");
    const editorInviteId = await inviteRole(editorAEmail, "editor");
    const scriptInviteId = await inviteRole(scriptAEmail, "scriptwriter");
    const clientRevInviteId = await inviteRole(clientRevEmail, "client_reviewer", {
      clientId: clientAId,
      projectIds: ["proj-alpha"],
    });

    // Sign up & accept invites
    const pmAuth = await signUpAndSignInWithInvite(pmAEmail, "PM A");
    pmACookie = pmAuth.cookie;
    const pmAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${pmInviteId}/accept`,
      headers: { cookie: pmACookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(pmAccept.statusCode).toBe(200);
    pmMemberId = (pmAccept.json() as { memberId: string }).memberId;

    const editorAuth = await signUpAndSignInWithInvite(editorAEmail, "Editor A");
    editorACookie = editorAuth.cookie;
    editorUserId = editorAuth.userId;
    const editorAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${editorInviteId}/accept`,
      headers: { cookie: editorACookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(editorAccept.statusCode).toBe(200);
    editorMemberId = (editorAccept.json() as { memberId: string }).memberId;

    const scriptAuth = await signUpAndSignInWithInvite(scriptAEmail, "Script A");
    scriptACookie = scriptAuth.cookie;
    const scriptAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${scriptInviteId}/accept`,
      headers: { cookie: scriptACookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(scriptAccept.statusCode).toBe(200);

    const clientAuth = await signUpAndSignInWithInvite(clientRevEmail, "Client Reviewer");
    clientRevCookie = clientAuth.cookie;
    const clientAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/${clientRevInviteId}/accept`,
      headers: { cookie: clientRevCookie },
      payload: { consent: { granted: true, policyVersion: "2026-11" } },
    });
    expect(clientAccept.statusCode).toBe(200);
    clientRevMemberId = (clientAccept.json() as { memberId: string }).memberId;

    // PM cannot invite agency_owner or demote agency_owner
    const pmInviteOwner = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: { cookie: pmACookie, "x-workspace-slug": slugA },
      payload: { email: `blocked-owner-${runTag}@studio.test`, role: "agency_owner" },
    });
    expect(pmInviteOwner.statusCode).toBe(403);

    const pmDemoteOwner = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/members/${ownerAMemberId}/role`,
      headers: { cookie: pmACookie, "x-workspace-slug": slugA },
      payload: { role: "editor" },
    });
    expect(pmDemoteOwner.statusCode).toBe(403);

    // PM CAN invite editor & update editor -> scriptwriter -> editor
    const pmUpdateEditor = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/members/${editorMemberId}/role`,
      headers: { cookie: pmACookie, "x-workspace-slug": slugA },
      payload: { role: "scriptwriter" },
    });
    expect(pmUpdateEditor.statusCode).toBe(200);
    await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/members/${editorMemberId}/role`,
      headers: { cookie: pmACookie, "x-workspace-slug": slugA },
      payload: { role: "editor" },
    });

    // Editor & Scriptwriter can read current workspace, but cannot read members/invitations/audit-logs
    for (const cookie of [editorACookie, scriptACookie]) {
      const current = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/current",
        headers: { cookie, "x-workspace-slug": slugA },
      });
      expect(current.statusCode).toBe(200);

      const membersDenied = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/members",
        headers: { cookie, "x-workspace-slug": slugA },
      });
      expect(membersDenied.statusCode).toBe(403);

      const logsDenied = await app.inject({
        method: "GET",
        url: "/api/v1/workspace/audit-logs",
        headers: { cookie, "x-workspace-slug": slugA },
      });
      expect(logsDenied.statusCode).toBe(403);
    }

    // client_reviewer can read /portal scoped to their client and granted projects, and is blocked from internal management
    const portalRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/portal",
      headers: { cookie: clientRevCookie, "x-workspace-slug": slugA },
    });
    expect(portalRes.statusCode).toBe(200);
    expect(portalRes.json()).toMatchObject({
      client: { id: clientAId, name: "Northstar Brand" },
      projects: [{ id: "proj-alpha" }],
    });

    const clientMembersDenied = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/members",
      headers: { cookie: clientRevCookie, "x-workspace-slug": slugA },
    });
    expect(clientMembersDenied.statusCode).toBe(403);

    // Owner updates client_reviewer project access & views audit logs
    const accessUpdate = await app.inject({
      method: "PUT",
      url: `/api/v1/workspace/members/${clientRevMemberId}/client-access`,
      headers: { cookie: ownerACookie, "x-workspace-slug": slugA },
      payload: { projectIds: ["proj-alpha", "proj-beta"] },
    });
    expect(accessUpdate.statusCode).toBe(200);

    const logsRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/audit-logs",
      headers: { cookie: ownerACookie, "x-workspace-slug": slugA },
    });
    expect(logsRes.statusCode).toBe(200);
    const logs = (logsRes.json() as { auditLogs: Array<{ action: string }> }).auditLogs;
    expect(logs.some((l) => l.action === "member.client_access_updated")).toBe(true);
  });

  it("enforces strict tenant isolation (403/404) and ignores activeOrganizationId across subdomains", async () => {
    // Even if Owner A's session has activeOrganizationId = workspaceAId, accessing slugB returns 403!
    await dbHandle.db
      .update(sessions)
      .set({ activeOrganizationId: workspaceAId })
      .where(eq(sessions.userId, ownerAUserId));

    const crossTenant = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: {
        cookie: ownerACookie,
        host: `${slugB}.localhost:4000`,
      },
    });
    expect(crossTenant.statusCode).toBe(403);
    expect(crossTenant.json()).toMatchObject({ code: "FORBIDDEN" });

    // Subdomain / header mismatch returns 403 TENANT_MISMATCH
    const mismatch = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: {
        cookie: ownerACookie,
        origin: `http://${slugA}.localhost:3000`,
        "x-workspace-slug": slugB,
      },
    });
    expect(mismatch.statusCode).toBe(403);
    expect(mismatch.json()).toMatchObject({ code: "TENANT_MISMATCH" });

    // Unknown workspace slug returns 404
    const notFound = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: {
        cookie: ownerACookie,
        "x-workspace-slug": `missing-${runTag}`,
      },
    });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json()).toMatchObject({ code: "WORKSPACE_NOT_FOUND" });

    // Outsider cannot access Workspace A
    const outsiderAccess = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: {
        cookie: outsiderCookie,
        "x-workspace-slug": slugA,
      },
    });
    expect(outsiderAccess.statusCode).toBe(403);
  });

  it("blocks mutations in read_only workspaces while allowing reads, and blocks all access when suspended", async () => {
    const [before] = await dbHandle.db
      .select({ rowVersion: workspaces.rowVersion })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceAId));

    // A direct lock is admin_lock (§4.4): refused without a reason.
    const lockWithoutReason = await app.inject({
      method: "PATCH",
      url: `/api/v1/platform/workspaces/${workspaceAId}/status`,
      headers: { cookie: platformCookie },
      payload: { status: "read_only", expectedRowVersion: before!.rowVersion },
    });
    expect(lockWithoutReason.statusCode).toBe(409);
    expect(lockWithoutReason.json()).toMatchObject({
      code: "INVALID_TRANSITION",
      command: "admin_lock",
      reason: "reason_required",
    });

    const toReadOnly = await app.inject({
      method: "PATCH",
      url: `/api/v1/platform/workspaces/${workspaceAId}/status`,
      headers: { cookie: platformCookie },
      payload: {
        status: "read_only",
        reason: "Overdue invoice > 7 days",
        expectedRowVersion: before!.rowVersion,
      },
    });
    expect(toReadOnly.statusCode).toBe(200);
    const locked = (toReadOnly.json() as { workspace: { rowVersion: number } }).workspace;
    expect(locked.rowVersion).toBe(before!.rowVersion + 1);

    // Reads & Caddy TLS remain allowed
    const readCurrent = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: { cookie: ownerACookie, "x-workspace-slug": slugA },
    });
    expect(readCurrent.statusCode).toBe(200);

    const caddyReadOnly = await app.inject({
      method: "GET",
      url: `/internal/caddy/allow-domain?domain=${slugA}.localhost`,
    });
    expect(caddyReadOnly.statusCode).toBe(200);

    // Mutations blocked: `authorize` answers `read_only` (§5.7).
    const blockedInvite = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/invitations",
      headers: { cookie: ownerACookie, "x-workspace-slug": slugA },
      payload: { email: `ro-blocked-${runTag}@studio.test`, role: "editor" },
    });
    expect(blockedInvite.statusCode).toBe(403);
    expect(blockedInvite.json()).toMatchObject({ reason: "read_only" });

    const blockedRoleUpdate = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspace/members/${pmMemberId}/role`,
      headers: { cookie: ownerACookie, "x-workspace-slug": slugA },
      payload: { role: "editor" },
    });
    expect(blockedRoleUpdate.statusCode).toBe(403);
    expect(blockedRoleUpdate.json()).toMatchObject({ reason: "read_only" });

    // Suspended blocks even reads and Caddy TLS
    const toSuspended = await app.inject({
      method: "PATCH",
      url: `/api/v1/platform/workspaces/${workspaceAId}/status`,
      headers: { cookie: platformCookie },
      payload: { status: "suspended", expectedRowVersion: locked.rowVersion },
    });
    expect(toSuspended.statusCode).toBe(200);
    const suspended = (toSuspended.json() as { workspace: { rowVersion: number } }).workspace;

    const suspendedRead = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/current",
      headers: { cookie: ownerACookie, "x-workspace-slug": slugA },
    });
    expect(suspendedRead.statusCode).toBe(403);
    expect(suspendedRead.json()).toMatchObject({ code: "WORKSPACE_SUSPENDED" });

    const caddySuspended = await app.inject({
      method: "GET",
      url: `/internal/caddy/allow-domain?domain=${slugA}.localhost`,
    });
    expect(caddySuspended.statusCode).toBe(403);

    // Restore to active
    const restore = await app.inject({
      method: "PATCH",
      url: `/api/v1/platform/workspaces/${workspaceAId}/status`,
      headers: { cookie: platformCookie },
      payload: { status: "active", expectedRowVersion: suspended.rowVersion },
    });
    expect(restore.statusCode).toBe(200);
  });

  it("supports GDPR/DPDP consent, data export, and PII anonymization while preserving audit integrity", async () => {
    // Record consent
    const consentRes = await app.inject({
      method: "POST",
      url: "/api/v1/me/consents",
      headers: { cookie: editorACookie, "x-workspace-slug": slugA },
      payload: {
        consentType: "dpdp_processing",
        granted: true,
        policyVersion: "2026-11",
      },
    });
    expect(consentRes.statusCode).toBe(201);

    // Data export
    const exportRes = await app.inject({
      method: "POST",
      url: "/api/v1/me/export",
      headers: { cookie: editorACookie },
    });
    expect(exportRes.statusCode).toBe(200);
    const exported = exportRes.json() as {
      user: { email: string };
      memberships: Array<{ workspaceSlug: string }>;
      consents: Array<{ consentType: string }>;
    };
    expect(exported.user.email).toBe(editorAEmail);
    expect(exported.memberships.some((m) => m.workspaceSlug === slugA)).toBe(true);
    expect(exported.consents.some((c) => c.consentType === "dpdp_processing")).toBe(true);

    // Sole owner with other members cannot delete without transferring ownership
    const ownerDeleteBlocked = await app.inject({
      method: "DELETE",
      url: "/api/v1/me",
      headers: { cookie: ownerACookie },
    });
    expect(ownerDeleteBlocked.statusCode).toBe(409);
    expect(ownerDeleteBlocked.json()).toMatchObject({
      code: "SOLE_OWNER_MUST_TRANSFER",
    });

    // Editor deletes their account -> PII anonymized, sessions revoked, audit log preserved
    const deleteRes = await app.inject({
      method: "DELETE",
      url: "/api/v1/me",
      headers: { cookie: editorACookie },
    });
    expect(deleteRes.statusCode).toBe(200);
    const deleteBody = deleteRes.json() as {
      anonymized: boolean;
      anonymizedEmail: string;
      revokedSessions: number;
    };
    expect(deleteBody.anonymized).toBe(true);
    expect(deleteBody.anonymizedEmail).toBe(`deleted-${editorUserId}@anonymized.invalid`);
    expect(deleteBody.revokedSessions).toBeGreaterThanOrEqual(1);

    // Old session cookie is now rejected
    const afterDeleteMe = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: editorACookie },
    });
    expect(afterDeleteMe.statusCode).toBe(401);

    // DB row anonymized & audit trail preserved
    const [anonymizedUser] = await dbHandle.db
      .select()
      .from(users)
      .where(eq(users.id, editorUserId))
      .limit(1);
    expect(anonymizedUser?.name).toBe("Deleted User");
    expect(anonymizedUser?.email).toBe(`deleted-${editorUserId}@anonymized.invalid`);
    expect(anonymizedUser?.deletedAt).not.toBeNull();

    const userLogs = await dbHandle.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.actorUserId, editorUserId));
    expect(userLogs.some((l) => l.action === "user.gdpr_anonymized")).toBe(true);

    // Unused variable assertion sanity
    expect(outsiderUserId.length).toBeGreaterThan(0);
  });

  it("enables 2FA TOTP, enforces twoFactorRedirect on sign-in, and verifies via TOTP and backup code", async () => {
    // 1. Enable 2FA TOTP for PM A
    const enableRes = await app.inject({
      method: "POST",
      url: "/api/auth/two-factor/enable",
      headers: {
        cookie: pmACookie,
        origin: "http://localhost:3000",
      },
      payload: { password, method: "totp" },
    });
    expect(enableRes.statusCode).toBe(200);
    const enableData = enableRes.json() as {
      method: string;
      totpURI: string;
      backupCodes: string[];
    };
    expect(enableData.method).toBe("totp");
    expect(enableData.totpURI).toContain("otpauth://totp/");
    expect(enableData.backupCodes.length).toBeGreaterThanOrEqual(5);

    // 2. Verify initial TOTP setup code to activate twoFactorEnabled on user
    const initialCode = generateTotpCode(enableData.totpURI);
    const verifySetupRes = await app.inject({
      method: "POST",
      url: "/api/auth/two-factor/verify-totp",
      headers: {
        cookie: pmACookie,
        origin: "http://localhost:3000",
      },
      payload: { code: initialCode },
    });
    expect(verifySetupRes.statusCode).toBe(200);

    // 3. Fresh sign-in must return twoFactorRedirect instead of an active session
    const challengeSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: pmAEmail, password },
    });
    expect(challengeSignIn.statusCode).toBe(200);
    expect(challengeSignIn.json()).toMatchObject({ twoFactorRedirect: true });
    const twoFactorCookie = extractCookies(challengeSignIn.headers["set-cookie"]);
    expect(twoFactorCookie).toContain("two_factor=");

    // Pending two_factor cookie alone cannot access protected API endpoints
    const unverifiedMe = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: twoFactorCookie },
    });
    expect(unverifiedMe.statusCode).toBe(401);

    // 4. Verify TOTP during challenge -> receives full session cookie
    const challengeCode = generateTotpCode(enableData.totpURI);
    const verifyTotpRes = await app.inject({
      method: "POST",
      url: "/api/auth/two-factor/verify-totp",
      headers: {
        cookie: twoFactorCookie,
        origin: "http://localhost:3000",
      },
      payload: { code: challengeCode },
    });
    expect(verifyTotpRes.statusCode).toBe(200);
    const verifiedSessionCookie = extractCookies(verifyTotpRes.headers["set-cookie"]);
    expect(verifiedSessionCookie).toContain("session_token=");

    const meAfterTotp = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { cookie: verifiedSessionCookie },
    });
    expect(meAfterTotp.statusCode).toBe(200);
    expect(meAfterTotp.json()).toMatchObject({
      user: { email: pmAEmail, twoFactorEnabled: true },
    });

    // 5. Sign in again and verify via single-use backup code
    const challengeSignIn2 = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: pmAEmail, password },
    });
    expect(challengeSignIn2.statusCode).toBe(200);
    const twoFactorCookie2 = extractCookies(challengeSignIn2.headers["set-cookie"]);
    const firstBackupCode = enableData.backupCodes[0] ?? "";

    const verifyBackupRes = await app.inject({
      method: "POST",
      url: "/api/auth/two-factor/verify-backup-code",
      headers: {
        cookie: twoFactorCookie2,
        origin: "http://localhost:3000",
      },
      payload: { code: firstBackupCode },
    });
    expect(verifyBackupRes.statusCode).toBe(200);
    const backupSessionCookie = extractCookies(verifyBackupRes.headers["set-cookie"]);
    expect(backupSessionCookie).toContain("session_token=");

    // Reusing the same backup code must fail
    const challengeSignIn3 = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: pmAEmail, password },
    });
    const twoFactorCookie3 = extractCookies(challengeSignIn3.headers["set-cookie"]);
    const reuseBackupRes = await app.inject({
      method: "POST",
      url: "/api/auth/two-factor/verify-backup-code",
      headers: {
        cookie: twoFactorCookie3,
        origin: "http://localhost:3000",
      },
      payload: { code: firstBackupCode },
    });
    expect(reuseBackupRes.statusCode).toBe(401);
  });

  it("issues host-only session cookies (no Domain=) and respects rememberMe=false vs rememberMe=true", async () => {
    const ephemeralSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: outsiderEmail, password, rememberMe: false },
    });
    expect(ephemeralSignIn.statusCode).toBe(200);
    const ephemeralCookies = ephemeralSignIn.headers["set-cookie"];
    const ephemeralList = Array.isArray(ephemeralCookies)
      ? ephemeralCookies
      : ephemeralCookies
        ? [ephemeralCookies]
        : [];
    const ephemeralTokenCookie = ephemeralList.find((c) => c.includes("session_token="));
    expect(ephemeralTokenCookie).toBeDefined();
    expect(ephemeralTokenCookie).not.toMatch(/;\s*Domain=/i);
    expect(ephemeralTokenCookie).not.toMatch(/;\s*Max-Age=/i);
    expect(ephemeralTokenCookie).not.toMatch(/;\s*Expires=/i);

    const persistentSignIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: "http://localhost:3000" },
      payload: { email: outsiderEmail, password, rememberMe: true },
    });
    expect(persistentSignIn.statusCode).toBe(200);
    const persistentCookies = persistentSignIn.headers["set-cookie"];
    const persistentList = Array.isArray(persistentCookies)
      ? persistentCookies
      : persistentCookies
        ? [persistentCookies]
        : [];
    const persistentTokenCookie = persistentList.find((c) => c.includes("session_token="));
    expect(persistentTokenCookie).toBeDefined();
    expect(persistentTokenCookie).not.toMatch(/;\s*Domain=/i);
    expect(persistentTokenCookie).toMatch(/;\s*Max-Age=604800/i);
  });

  it("exposes /api/v1/auth/methods and supports magicLink + emailOTP sign-in with lastUsedMethod cookie", async () => {
    const methodsRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/methods",
    });
    expect(methodsRes.statusCode).toBe(200);
    expect(methodsRes.json()).toEqual({
      emailPassword: true,
      magicLink: true,
      emailOtp: true,
      social: { google: false, github: false },
    });

    const beforeCount = sentEmails.length;
    const otpSendRes = await app.inject({
      method: "POST",
      url: "/api/auth/email-otp/send-verification-otp",
      headers: { origin: "http://localhost:3000" },
      payload: { email: outsiderEmail, type: "sign-in" },
    });
    expect(otpSendRes.statusCode).toBe(200);

    const otpEmail = sentEmails.slice(beforeCount).find((e) => e.type === "email_otp");
    expect(otpEmail?.otp).toBeDefined();

    const otpSignInRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email-otp",
      headers: { origin: "http://localhost:3000" },
      payload: { email: outsiderEmail, otp: otpEmail?.otp },
    });
    expect(otpSignInRes.statusCode).toBe(200);
    const otpCookies = extractCookies(otpSignInRes.headers["set-cookie"]);
    expect(otpCookies).toContain("session_token=");
    expect(otpCookies).toContain("last_used_login_method=email-otp");

    const mlBefore = sentEmails.length;
    const mlSendRes = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/magic-link",
      headers: { origin: "http://localhost:3000" },
      payload: { email: outsiderEmail, callbackURL: "http://localhost:3000/" },
    });
    expect(mlSendRes.statusCode).toBe(200);
    const mlEmail = sentEmails.slice(mlBefore).find((e) => e.type === "magic_link");
    expect(mlEmail?.url).toBeDefined();
  });
});
