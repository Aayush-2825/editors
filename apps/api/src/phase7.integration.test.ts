import { createAuth, createRedisClient } from "@repo/auth";
import {
  clients,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  projects,
  sessions,
  users,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import { computeStorageQuotaState, isDerivedPreviewKey } from "@repo/shared";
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

describe("apps/api Phase 7 integration tests (Billing, Metering, Grace, Library, Guides, Claim)", () => {
  const databaseUrl =
    testDatabaseUrls().runtime;
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-p7-${runTag}`;
  const workspaceSlug = `p7-studio-${runTag}`;
  const clientId = `client-p7-${runTag}`;
  const inviterUserId = `inviter-p7-${runTag}`;

  const ownerEmail = `owner-p7-${runTag}@example.com`;
  const editorEmail = `editor-p7-${runTag}@example.com`;
  const clientEmail = `client-p7-${runTag}@example.com`;
  const platformEmail = `platform-p7-${runTag}@example.com`;
  const password = "Phase7Password!123";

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
  let ownerCookies = "";
  let editorCookies = "";
  let clientCookies = "";
  let platformCookies = "";

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "phase7-integration-test-secret-0123456789abcdef",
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
      sendEmail: async () => undefined,
      logger: false,
    });

    await dbHandle.db.insert(users).values({
      id: inviterUserId,
      email: `inviter-p7-${runTag}@example.com`,
      name: "Inviter P7",
      emailVerified: true,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Phase 7 Studio",
      slug: workspaceSlug,
      status: "active",
      setupFeeStatus: "paid",
    });

    await dbHandle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "P7 Client",
    });

    const signUpRole = async (
      email: string,
      name: string,
      role: "agency_owner" | "editor" | "client_reviewer",
    ) => {
      const invId = generateId();
      await dbHandle.db.insert(invitations).values({
        id: invId,
        workspaceId,
        email,
        role,
        inviterId: inviterUserId,
        clientId: role === "client_reviewer" ? clientId : null,
        status: "pending",
        expiresAt: new Date(Date.now() + 3600_000),
      });

      const res = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { host: `${workspaceSlug}.localhost:4000` },
        payload: { email, password, name, invitationId: invId },
      });
      expect(res.statusCode).toBe(200);
      // Invite-only sign-up opens no session (A9): sign in.
      const cookies = extractCookies(
        (await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: { host: `${workspaceSlug}.localhost:4000` }, payload: { email, password } })).headers["set-cookie"],
      );
      const [u] = await dbHandle.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      await dbHandle.db.insert(workspaceMembers).values({
        id: generateId(),
        workspaceId,
        userId: u!.id,
        role,
        clientId: role === "client_reviewer" ? clientId : null,
      });
      return cookies;
    };

    ownerCookies = await signUpRole(ownerEmail, "Owner P7", "agency_owner");
    editorCookies = await signUpRole(editorEmail, "Editor P7", "editor");
    clientCookies = await signUpRole(clientEmail, "Client P7", "client_reviewer");

    // A platform operator: signed up like anyone, then taken out of the workspace.
    platformCookies = await signUpRole(platformEmail, "Platform P7", "editor");
    const [operator] = await dbHandle.db.select({ id: users.id }).from(users).where(eq(users.email, platformEmail));
    await dbHandle.db.delete(workspaceMembers).where(eq(workspaceMembers.userId, operator!.id));
    await dbHandle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, operator!.id));
  });

  afterAll(async () => {
    const testUsers = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [ownerEmail, editorEmail, clientEmail, platformEmail]));
    const userIds = testUsers.map((u) => u.id);
    if (userIds.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, userIds));
      await dbHandle.db.delete(users).where(inArray(users.id, userIds));
    }
    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await dbHandle.db.delete(users).where(eq(users.id, inviterUserId));
    await app.close();
    await redis.quit().catch(() => undefined);
    await dbHandle.pool.end().catch(() => undefined);
  });

  it("computes storage quota thresholds (80/100/110%) and excludes previews/ keys", () => {
    expect(isDerivedPreviewKey("previews/ws-1/vid-1/master.m3u8")).toBe(true);
    expect(isDerivedPreviewKey("originals/ws-1/vid-1/source.mp4")).toBe(false);

    expect(
      computeStorageQuotaState({
        billedBytes: 400_000_000_000,
        quotaBytes: 500_000_000_000,
        overageEnabled: false,
      }),
    ).toEqual({ percentUsed: 80, level: "warning_80", uploadsBlocked: false });

    expect(
      computeStorageQuotaState({
        billedBytes: 550_000_000_000,
        quotaBytes: 500_000_000_000,
        overageEnabled: false,
      }),
    ).toEqual({ percentUsed: 110, level: "blocked_110", uploadsBlocked: true });
  });

  it("enforces billing RBAC, idempotent webhooks, and 7-day grace -> read_only", async () => {
    const edBilling = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/billing",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
    });
    expect(edBilling.statusCode).toBe(403);

    const owBilling = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/billing",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
    });
    expect(owBilling.statusCode).toBe(200);

    // Insert an invoice overdue by 8 days
    const overdueId = generateId();
    await dbHandle.db.insert(workspaceInvoices).values({
      id: overdueId,
      workspaceId,
      provider: "stripe",
      amountCents: 9900,
      currency: "USD",
      status: "open",
      dueAt: new Date(Date.now() - 8 * 86_400_000),
    });

    const graceRes = await app.inject({
      method: "POST",
      url: `/api/v1/platform/workspaces/${workspaceId}/billing/run-grace-check`,
      headers: { cookie: platformCookies },
    });
    expect(graceRes.statusCode).toBe(200);
    expect((graceRes.json() as { transitionedToReadOnly: boolean }).transitionedToReadOnly).toBe(true);

    // Webhook invoice.paid restores active and deduplicates replays
    const eventId = `evt-paid-${runTag}`;
    const wh1 = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/billing/stripe",
      payload: {
        eventId,
        eventType: "invoice.paid",
        workspaceId,
        invoiceId: overdueId,
        amountCents: 9900,
        currency: "USD",
      },
    });
    expect(wh1.statusCode).toBe(200);
    expect((wh1.json() as { deduplicated: boolean }).deduplicated).toBe(false);

    const wh2 = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/billing/stripe",
      payload: {
        eventId,
        eventType: "invoice.paid",
        workspaceId,
        invoiceId: overdueId,
        amountCents: 9900,
        currency: "USD",
      },
    });
    expect(wh2.statusCode).toBe(200);
    expect((wh2.json() as { deduplicated: boolean }).deduplicated).toBe(true);
  });

  it("enforces library, guides, and project claim RBAC", async () => {
    // Client blocked from library & guides
    const clLib = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/library",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: clientCookies },
    });
    expect(clLib.statusCode).toBe(403);

    const clGuides = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/guides",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: clientCookies },
    });
    expect(clGuides.statusCode).toBe(403);

    // Editor cannot author guides or add library resources
    const edGuide = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/guides",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
      payload: { title: "Illegal guide", category: "editing", isRequired: true },
    });
    expect(edGuide.statusCode).toBe(403);

    // Owner publishes guide, Editor marks as read
    const owGuide = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/guides",
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
      payload: {
        title: "Studio SOP",
        category: "editing",
        isRequired: true,
        bodyMarkdown: "Follow naming conventions.",
      },
    });
    expect(owGuide.statusCode).toBe(201);
    const guideId = (owGuide.json() as { guide: { id: string } }).guide.id;

    const edRead = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/guides/${guideId}/read`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
    });
    expect(edRead.statusCode).toBe(200);

    // Claiming is a self-assignment, so an editor may not; the owner may.
    const projId = generateId();
    await dbHandle.db.insert(projects).values({
      id: projId,
      workspaceId,
      name: "Claimable Batch",
      status: "active",
    });

    const claimRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/projects/${projId}/claim`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: editorCookies },
    });
    expect(claimRes.statusCode).toBe(403);

    const ownerClaim = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/projects/${projId}/claim`,
      headers: { host: `${workspaceSlug}.localhost:4000`, cookie: ownerCookies },
    });
    expect(ownerClaim.statusCode).toBe(200);
    expect((ownerClaim.json() as { claimed: boolean }).claimed).toBe(true);
  });
});
