import { createAuth, createRedisClient } from "@repo/auth";
import {
  accessRequests,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  sessions,
  users,
  workspaces,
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

describe("apps/api onboarding access requests", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const adminEmail = `onboarding-admin-${runTag}@example.com`;
  const password = "OnboardingPassword!123";
  const requestEmail = `agency-${runTag}@example.com`;
  const testIp = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
  const workspaceId = `ws-onboarding-${runTag}`;
  const inviterUserId = `inviter-onboarding-${runTag}`;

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
  let adminCookies = "";
  let createdRequestId: string | null = null;

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "onboarding-integration-test-secret-0123456789",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: async () => undefined,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      redis,
      domainConfig,
      rateLimitMax: 1000,
      allowPublicSignUp: true,
      sendEmail: async () => undefined,
      logger: false,
    });

    await dbHandle.db.insert(users).values({
      id: inviterUserId,
      email: `inviter-onboarding-${runTag}@example.com`,
      name: "Onboarding Inviter",
      emailVerified: true,
    });
    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Onboarding Review Studio",
      slug: `onboarding-${runTag}`,
      status: "active",
      setupFeeStatus: "paid",
    });
    const invitationId = generateId();
    await dbHandle.db.insert(invitations).values({
      id: invitationId,
      workspaceId,
      email: adminEmail,
      role: "agency_owner",
      inviterId: inviterUserId,
      status: "pending",
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { host: "localhost:4000" },
      payload: {
        email: adminEmail,
        password,
        name: "Onboarding Admin",
        invitationId,
      },
    });
    expect(signUp.statusCode).toBe(200);
    // Invite-only sign-up opens no session (A9): sign in.
    adminCookies = extractCookies(
      (await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: { host: "localhost:4000" }, payload: { email: adminEmail, password } })).headers["set-cookie"],
    );

    await dbHandle.db
      .update(users)
      .set({ isPlatformAdmin: true })
      .where(eq(users.email, adminEmail));
  });

  afterAll(async () => {
    if (createdRequestId) {
      await dbHandle.db
        .delete(accessRequests)
        .where(eq(accessRequests.id, createdRequestId));
    }
    await dbHandle.db
      .delete(accessRequests)
      .where(eq(accessRequests.email, requestEmail));
    const [admin] = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, adminEmail))
      .limit(1);
    if (admin) {
      await dbHandle.db
        .delete(sessions)
        .where(inArray(sessions.userId, [admin.id]));
      await dbHandle.db.delete(users).where(eq(users.id, admin.id));
    }
    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await dbHandle.db.delete(users).where(eq(users.id, inviterUserId));
    await app.close();
    await redis.quit().catch(() => undefined);
    await dbHandle.pool.end().catch(() => undefined);
  });

  it("accepts a public request, deduplicates it, and lets a platform admin review it", async () => {
    const payload = {
      name: "Agency Lead",
      email: requestEmail,
      agencyName: `Onboarding Agency ${runTag}`,
      teamSize: "11-50",
      buyingRoute: "agency",
      message: "Client review is slowing us down.",
      source: "request-page",
      website: "",
    };

    const created = await app.inject({
      method: "POST",
      url: "/api/v1/public/access-requests",
      headers: { host: "localhost:4000", "x-forwarded-for": testIp },
      payload,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ ok: true });

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/v1/public/access-requests",
      headers: { host: "localhost:4000", "x-forwarded-for": testIp },
      payload,
    });
    expect(duplicate.statusCode).toBe(202);
    expect(duplicate.json()).toMatchObject({ ok: true, duplicate: true });

    const honeypot = await app.inject({
      method: "POST",
      url: "/api/v1/public/access-requests",
      headers: { host: "localhost:4000", "x-forwarded-for": testIp },
      payload: { ...payload, email: `bot-${runTag}@example.com`, website: "spam" },
    });
    expect(honeypot.statusCode).toBe(202);

    const [row] = await dbHandle.db
      .select()
      .from(accessRequests)
      .where(eq(accessRequests.email, requestEmail))
      .limit(1);
    expect(row).toBeTruthy();
    createdRequestId = row!.id;

    const listUnauthed = await app.inject({
      method: "GET",
      url: "/api/v1/platform/access-requests",
      headers: { host: "localhost:4000" },
    });
    expect(listUnauthed.statusCode).toBe(401);

    const list = await app.inject({
      method: "GET",
      url: "/api/v1/platform/access-requests?status=pending",
      headers: { host: "localhost:4000", cookie: adminCookies },
    });
    expect(list.statusCode).toBe(200);
    const listed = list.json() as {
      accessRequests: Array<{ id: string; email: string; status: string }>;
    };
    expect(
      listed.accessRequests.some((item) => item.id === row!.id),
    ).toBe(true);

    const review = await app.inject({
      method: "PATCH",
      url: `/api/v1/platform/access-requests/${row!.id}`,
      headers: { host: "localhost:4000", cookie: adminCookies },
      payload: { status: "approved", reviewNote: "Looks good for a pilot." },
    });
    expect(review.statusCode).toBe(200);
    expect(review.json()).toMatchObject({
      accessRequest: {
        id: row!.id,
        status: "approved",
        reviewNote: "Looks good for a pilot.",
      },
    });
  });
});
