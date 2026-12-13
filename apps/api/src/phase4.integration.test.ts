import { createAuth, createRedisClient } from "@repo/auth";
import {
  clients,
  createDb,
  editorLedgerEntries,
  eq,
  generateId,
  inArray,
  invitations,
  projects,
  sessions,
  tasks,
  users,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { DEFAULT_WORKFLOW_STATUSES } from "@repo/shared";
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

describe("apps/api Phase 4 integration tests (Workload, Payouts, Tips, CSV, Puck)", () => {
  const databaseUrl =
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres_dev_password_change_me@localhost:5432/agency_workspace";
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const dbHandle = createDb(databaseUrl);
  const redis = createRedisClient(redisUrl);
  const runTag = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const workspaceId = `ws-p4-${runTag}`;
  const workspaceSlug = `p4-studio-${runTag}`;
  const clientId = `client-p4-${runTag}`;
  const projectId = `proj-p4-${runTag}`;

  const ownerEmail = `p4-owner-${runTag}@example.com`;
  const pmEmail = `p4-pm-${runTag}@example.com`;
  const editorEmail = `p4-editor-${runTag}@example.com`;
  const reviewerEmail = `p4-reviewer-${runTag}@example.com`;
  const password = "Phase4Password!123";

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
  let pmCookies = "";
  let editorCookies = "";
  let reviewerCookies = "";
  let editorUserId = "";
  let inProgressStatusId = "";
  let changesRequestedStatusId = "";
  let approvedStatusId = "";

  beforeAll(async () => {
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: "phase4-integration-test-secret-0123456789abcdef",
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      sendEmail: async () => undefined,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      domainConfig,
      sendEmail: async () => undefined,
      redis,
      rateLimitMax: 500,
      allowPublicSignUp: true,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: "Phase 4 Studio",
      slug: workspaceSlug,
      status: "active",
      payoutsEnabled: false,
    });

    const inviterSeedId = generateId();
    await dbHandle.db.insert(users).values({
      id: inviterSeedId,
      name: "P4 Seed",
      email: `p4-seed-${runTag}@example.com`,
      emailVerified: true,
    });

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await dbHandle.db.insert(invitations).values([
      {
        id: generateId(),
        workspaceId,
        email: ownerEmail,
        role: "agency_owner",
        status: "pending",
        expiresAt,
        inviterId: inviterSeedId,
      },
      {
        id: generateId(),
        workspaceId,
        email: pmEmail,
        role: "project_manager",
        status: "pending",
        expiresAt,
        inviterId: inviterSeedId,
      },
      {
        id: generateId(),
        workspaceId,
        email: editorEmail,
        role: "editor",
        status: "pending",
        expiresAt,
        inviterId: inviterSeedId,
      },
      {
        id: generateId(),
        workspaceId,
        email: reviewerEmail,
        role: "client_reviewer",
        status: "pending",
        expiresAt,
        inviterId: inviterSeedId,
      },
    ]);

    for (const [email, name] of [
      [ownerEmail, "Owner P4"],
      [pmEmail, "PM P4"],
      [editorEmail, "Editor P4"],
      [reviewerEmail, "Reviewer P4"],
    ] as const) {
      await auth.api.signUpEmail({
        body: { email, password, name },
        headers: new Headers({ origin: "http://localhost:3000" }),
      });
    }

    const userRows = await dbHandle.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        inArray(users.email, [
          ownerEmail,
          pmEmail,
          editorEmail,
          reviewerEmail,
        ]),
      );
    const idByEmail = new Map(userRows.map((u) => [u.email, u.id]));
    editorUserId = idByEmail.get(editorEmail)!;

    await dbHandle.db.insert(clients).values({
      id: clientId,
      workspaceId,
      name: "Client P4",
    });

    await dbHandle.db.insert(workspaceMembers).values([
      {
        id: generateId(),
        workspaceId,
        userId: idByEmail.get(ownerEmail)!,
        role: "agency_owner",
        employmentType: "in_house",
      },
      {
        id: generateId(),
        workspaceId,
        userId: idByEmail.get(pmEmail)!,
        role: "project_manager",
        employmentType: "in_house",
      },
      {
        id: generateId(),
        workspaceId,
        userId: editorUserId,
        role: "editor",
        employmentType: "freelancer",
      },
      {
        id: generateId(),
        workspaceId,
        userId: idByEmail.get(reviewerEmail)!,
        role: "client_reviewer",
        employmentType: "client_contact",
        clientId,
      },
    ]);

    await dbHandle.db.insert(projects).values({
      id: projectId,
      workspaceId,
      clientId,
      name: "P4 Campaign",
      status: "active",
    });

    for (const tpl of DEFAULT_WORKFLOW_STATUSES) {
      const id = generateId();
      await dbHandle.db.insert(workflowStatuses).values({
        id,
        workspaceId,
        label: tpl.label,
        systemCategory: tpl.systemCategory,
        color: tpl.color,
        position: tpl.position,
        isDefault: tpl.isDefault,
      });
      if (tpl.systemCategory === "in_progress") inProgressStatusId = id;
      if (tpl.systemCategory === "changes_requested") {
        changesRequestedStatusId = id;
      }
      if (tpl.systemCategory === "approved") approvedStatusId = id;
    }

    const signIn = async (email: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: "http://localhost:3000" },
        payload: { email, password },
      });
      return extractCookies(res.headers["set-cookie"]);
    };

    ownerCookies = await signIn(ownerEmail);
    pmCookies = await signIn(pmEmail);
    editorCookies = await signIn(editorEmail);
    reviewerCookies = await signIn(reviewerEmail);
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(
        inArray(users.email, [
          ownerEmail,
          pmEmail,
          editorEmail,
          reviewerEmail,
          `p4-seed-${runTag}@example.com`,
        ]),
      );
    const uids = userRows.map((u) => u.id);

    await dbHandle.db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    if (uids.length > 0) {
      await dbHandle.db.delete(sessions).where(inArray(sessions.userId, uids));
      await dbHandle.db.delete(users).where(inArray(users.id, uids));
    }
    await app.close();
    await redis.quit();
    await dbHandle.close();
  });

  it("enforces workload RBAC, CSV formula escaping, no earning on task moves (D6), tips, and concurrent payout locks", async () => {
    const ownerHeaders = {
      cookie: ownerCookies,
      "x-workspace-slug": workspaceSlug,
    };
    const editorHeaders = {
      cookie: editorCookies,
      "x-workspace-slug": workspaceSlug,
    };
    const reviewerHeaders = {
      cookie: reviewerCookies,
      "x-workspace-slug": workspaceSlug,
    };

    // 1. Create a task with a formula-injection title to test CSV escaping
    const taskId = generateId();
    await dbHandle.db.insert(tasks).values({
      id: taskId,
      workspaceId,
      projectId,
      statusId: inProgressStatusId,
      assigneeId: editorUserId,
      title: "=HYPERLINK(\"http://evil.example\")",
      priority: "high",
      position: 0,
    });

    // 2. client_reviewer is blocked from workload and payouts
    const revWorkload = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/workload",
      headers: reviewerHeaders,
    });
    expect(revWorkload.statusCode).toBe(403);

    const revPayouts = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/payouts/summary",
      headers: reviewerHeaders,
    });
    expect(revPayouts.statusCode).toBe(403);

    // 3. CSV export escapes formula-injection prefix
    const tasksCsvRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/tasks/export.csv?projectId=${projectId}`,
      headers: ownerHeaders,
    });
    expect(tasksCsvRes.statusCode).toBe(200);
    expect(tasksCsvRes.body).toContain("'=HYPERLINK");

    // 4. Enable payouts & set editor rate ($50 = 5000 cents)
    const enableRes = await app.inject({
      method: "PATCH",
      url: "/api/v1/workspace/payouts/settings",
      headers: ownerHeaders,
      payload: { payoutsEnabled: true },
    });
    expect(enableRes.statusCode).toBe(200);

    const rateRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspace/payouts/profiles/${editorUserId}`,
      headers: ownerHeaders,
      payload: {
        rateMode: "per_approved_task",
        rateCents: 5000,
        currency: "USD",
      },
    });
    expect(rateRes.statusCode).toBe(200);

    // 5. D6: earnings accrue only on final review approval (A8). Dragging to
    //    approved is a system move: 409 SYSTEM_TRANSITION, and no earning.
    const dragApprove = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/tasks/${taskId}/move`,
      headers: ownerHeaders,
      payload: { statusId: approvedStatusId, position: 0, expectedRowVersion: 0 },
    });
    expect(dragApprove.statusCode).toBe(409);
    expect(dragApprove.json()).toMatchObject({ code: "SYSTEM_TRANSITION" });
    const dragEarnings = await dbHandle.db
      .select({ id: editorLedgerEntries.id })
      .from(editorLedgerEntries)
      .where(eq(editorLedgerEntries.taskId, taskId));
    expect(dragEarnings).toHaveLength(0);

    // Until A8 accrues on final approval, a fixture stands in for that earning
    // so the balance and payout-lock checks below keep their meaning.
    await dbHandle.db.insert(editorLedgerEntries).values({
      id: generateId(),
      workspaceId,
      editorUserId,
      projectId,
      taskId,
      entryType: "earning",
      amountCents: 5000,
      currency: "USD",
      note: "Fixture: final approval earning (A8)",
    });

    // 6. Send a $25 (2500 cents) tip
    const tipRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/payouts/ledger",
      headers: ownerHeaders,
      payload: {
        editorUserId,
        entryType: "tip",
        amountCents: 2500,
        currency: "USD",
        note: "Great turnaround",
      },
    });
    expect(tipRes.statusCode).toBe(201);

    const summaryRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/payouts/summary",
      headers: editorHeaders,
    });
    expect(summaryRes.statusCode).toBe(200);
    const summaryBody = summaryRes.json() as {
      editors: Array<{
        totalEarnedCents: number;
        totalTipsCents: number;
        owedNowCents: number;
      }>;
    };
    expect(summaryBody.editors[0]?.totalEarnedCents).toBe(7500);
    expect(summaryBody.editors[0]?.totalTipsCents).toBe(2500);
    expect(summaryBody.editors[0]?.owedNowCents).toBe(7500);

    // 7. Concurrent payout requests: two $50 requests against $75 balance -> 1 wins (201), 1 fails (409)
    const [reqA, reqB] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/v1/workspace/payouts/requests",
        headers: editorHeaders,
        payload: {
          amountCents: 5000,
          payoutMethod: "Wise",
          payoutDetails: "editor@wise.example",
        },
      }),
      app.inject({
        method: "POST",
        url: "/api/v1/workspace/payouts/requests",
        headers: editorHeaders,
        payload: {
          amountCents: 5000,
          payoutMethod: "Wise",
          payoutDetails: "editor@wise.example",
        },
      }),
    ]);

    const statuses = [reqA.statusCode, reqB.statusCode].sort();
    expect(statuses).toEqual([201, 409]);

    // 7b. Strict Round 1 Payouts 403 RBAC checks
    const pmHeaders = {
      cookie: pmCookies,
      "x-workspace-slug": workspaceSlug,
    };

    // agency_owner cannot request a payout for itself
    const ownerReqRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/payouts/requests",
      headers: ownerHeaders,
      payload: {
        amountCents: 1000,
        payoutMethod: "Wise",
        payoutDetails: "owner@wise.example",
      },
    });
    expect(ownerReqRes.statusCode).toBe(403);

    // project_manager can view team balances (200), but cannot tip, set rates, or request payout (403)
    const pmSummaryRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/payouts/summary",
      headers: pmHeaders,
    });
    expect(pmSummaryRes.statusCode).toBe(200);

    const pmTipRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/payouts/ledger",
      headers: pmHeaders,
      payload: {
        editorUserId,
        entryType: "tip",
        amountCents: 500,
        currency: "USD",
        note: "PM tip attempt",
      },
    });
    expect(pmTipRes.statusCode).toBe(403);

    const pmReqRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/payouts/requests",
      headers: pmHeaders,
      payload: {
        amountCents: 500,
        payoutMethod: "Wise",
        payoutDetails: "pm@wise.example",
      },
    });
    expect(pmReqRes.statusCode).toBe(403);

    // editor cannot send tips or configure rates
    const editorTipRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/payouts/ledger",
      headers: editorHeaders,
      payload: {
        editorUserId,
        entryType: "tip",
        amountCents: 500,
        currency: "USD",
        note: "Self tip attempt",
      },
    });
    expect(editorTipRes.statusCode).toBe(403);

    // 8. Save & read Puck dashboard layout
    const putLayout = await app.inject({
      method: "PUT",
      url: "/api/v1/workspace/dashboard/layout",
      headers: editorHeaders,
      payload: {
        root: { props: { title: "Custom Editor" } },
        content: [
          {
            type: "editor_payouts",
            props: { id: "p1", title: "My Earnings" },
          },
        ],
      },
    });
    expect(putLayout.statusCode).toBe(200);

    const getLayout = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/dashboard/layout",
      headers: editorHeaders,
    });
    expect(getLayout.statusCode).toBe(200);
    expect(
      (getLayout.json() as { isCustom: boolean }).isCustom,
    ).toBe(true);
  });

  // D6: implemented by A8 (earnings accrue on final review approval only).
  it.todo("earning created once on final approval");
  it.todo("later approvals of newer versions do not pay again");
});
