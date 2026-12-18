import { createAuth, createRedisClient, type SendAuthEmailFn } from "@repo/auth";
import {
  clientProjectAccess,
  clients,
  createDb,
  eq,
  generateId,
  inArray,
  invitations,
  sessions,
  tasks,
  users,
  workspaceMembers,
  workspaces,
  testDatabaseUrls,
} from "@repo/db/testing";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMailbox, signUpInvited } from "../test/invited-user.js";
import { buildApiServer } from "./app.js";
import type { DomainConfig } from "./lib/domain.js";
import { toAuthRedisAdapter } from "./services/redis-adapter.js";
import { createWorkspaceSlugCache } from "./services/workspace-cache.js";

const DATABASE_URL =
  testDatabaseUrls().runtime;
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const TEST_SECRET = "test-better-auth-secret-minimum-32-chars-long";
const runTag = `p2-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return "";
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list
    .map((entry) => entry.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

describe("apps/api Phase 2 integration tests (Projects, Workflows & Flat Tasks)", () => {
  const dbHandle = createDb(DATABASE_URL);
  const redis = createRedisClient(REDIS_URL);
  let app: FastifyInstance;

  const workspaceId = generateId();
  const workspaceSlug = `p2-studio-${runTag}`;
  const ownerId = generateId();
  const editorId = generateId();
  const clientReviewerId = generateId();
  const clientId = generateId();
  const otherClientId = generateId();

  const ownerEmail = `owner-${runTag}@example.com`;
  const editorEmail = `editor-${runTag}@example.com`;
  const reviewerEmail = `reviewer-${runTag}@example.com`;
  const password = "StrongPassword123!";

  let ownerCookies = "";
  let editorCookies = "";
  let reviewerCookies = "";

  const domainConfig: DomainConfig = {
    nodeEnv: "test",
    rootDomain: "localhost",
    appDomain: "localhost",
    apiDomain: "localhost",
    realtimeDomain: "localhost",
    appUrl: "http://localhost:3000",
    apiUrl: "http://localhost:4000",
  };

  const mailbox = createMailbox();
  const sendEmail: SendAuthEmailFn = mailbox.send;

  beforeAll(async () => {
    const workspaceCache = createWorkspaceSlugCache(dbHandle.db, redis);
    const auth = createAuth({
      db: dbHandle.db,
      redis: toAuthRedisAdapter(redis),
      secret: TEST_SECRET,
      baseURL: "http://localhost:4000",
      appURL: "http://localhost:3000",
      rootDomain: "localhost",
      appDomain: "localhost",
      realtimeDomain: "localhost",
      nodeEnv: "test",
      sendEmail,
      isActiveWorkspaceSlug: workspaceCache.isActive,
    });

    app = await buildApiServer({
      db: dbHandle.db,
      auth,
      domainConfig,
      sendEmail,
      redis,
      workspaceCache,
      rateLimitMax: 500,
    });
    await app.ready();

    // Seed workspace + pending invitations so invite-only Better Auth sign-up succeeds
    const inviterSeedId = generateId();
    await dbHandle.db.insert(users).values({
      id: inviterSeedId,
      name: "Seed Admin",
      email: `seed-${runTag}@example.com`,
      emailVerified: true,
    });

    await dbHandle.db.insert(workspaces).values({
      id: workspaceId,
      name: `Phase 2 Studio ${runTag}`,
      slug: workspaceSlug,
      status: "active",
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
      [ownerEmail, "Agency Owner"],
      [editorEmail, "Lead Editor"],
      [reviewerEmail, "Client Reviewer"],
    ] as const) {
      await signUpInvited(app, dbHandle.db, mailbox, { email, password, name, workspaceId, inviterId: inviterSeedId });
    }

    const userRows = await dbHandle.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.email, [ownerEmail, editorEmail, reviewerEmail]));

    const idByEmail = new Map(userRows.map((u) => [u.email, u.id]));
    const resolvedOwnerId = idByEmail.get(ownerEmail) ?? ownerId;
    const resolvedEditorId = idByEmail.get(editorEmail) ?? editorId;
    const resolvedReviewerId = idByEmail.get(reviewerEmail) ?? clientReviewerId;

    await dbHandle.db.insert(clients).values([
      { id: clientId, workspaceId, name: "Acme Client", company: "Acme Corp" },
      { id: otherClientId, workspaceId, name: "Other Client", company: "Other Co" },
    ]);

    await dbHandle.db.insert(workspaceMembers).values([
      {
        id: generateId(),
        workspaceId,
        userId: resolvedOwnerId,
        role: "agency_owner",
        employmentType: "in_house",
      },
      {
        id: generateId(),
        workspaceId,
        userId: resolvedEditorId,
        role: "editor",
        employmentType: "freelancer",
      },
      {
        id: generateId(),
        workspaceId,
        userId: resolvedReviewerId,
        role: "client_reviewer",
        employmentType: "client_contact",
        clientId,
      },
    ]);

    const signIn = async (email: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: "http://localhost:3000" },
        payload: { email, password },
      });
      expect(res.statusCode).toBe(200);
      return extractCookies(res.headers["set-cookie"]);
    };

    ownerCookies = await signIn(ownerEmail);
    editorCookies = await signIn(editorEmail);
    reviewerCookies = await signIn(reviewerEmail);
  });

  afterAll(async () => {
    const userRows = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.email, [ownerEmail, editorEmail, reviewerEmail]));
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

  it("enforces RBAC on project creation, server-side workflow transitions, pagination, and client portal isolation", async () => {
    const tenantHeader = {
      cookie: ownerCookies,
      "x-workspace-slug": workspaceSlug,
    };

    // 1. Editor cannot create projects (403)
    const editorCreateProj = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/projects",
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { name: "Unauthorized Project" },
    });
    expect(editorCreateProj.statusCode).toBe(403);

    // 2. Owner creates two projects (one for Acme Client, one for Other Client)
    const projRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/projects",
      headers: tenantHeader,
      payload: {
        name: "Acme Launch Film",
        clientId,
        dueAt: "2026-12-31T23:59:59Z",
      },
    });
    expect(projRes.statusCode).toBe(201);
    const acmeProjectId = (projRes.json() as { project: { id: string } }).project.id;

    const otherProjRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspace/projects",
      headers: tenantHeader,
      payload: {
        name: "Secret Other Client Project",
        clientId: otherClientId,
      },
    });
    expect(otherProjRes.statusCode).toBe(201);

    // A client sees only the projects they are granted.
    const [reviewerMember] = await dbHandle.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.clientId, clientId));
    await dbHandle.db
      .insert(clientProjectAccess)
      .values({ id: generateId(), workspaceId, clientId, memberId: reviewerMember!.id, projectId: acmeProjectId });

    // 3. Fetch auto-seeded workflow statuses
    const statusRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/workflow-statuses",
      headers: tenantHeader,
    });
    expect(statusRes.statusCode).toBe(200);
    const statuses = (
      statusRes.json() as {
        statuses: Array<{ id: string; systemCategory: string }>;
      }
    ).statuses;
    const backlogStatus = statuses.find((s) => s.systemCategory === "backlog")!;
    const inProgressStatus = statuses.find((s) => s.systemCategory === "in_progress")!;
    const approvedStatus = statuses.find((s) => s.systemCategory === "approved")!;
    const deliveredStatus = statuses.find((s) => s.systemCategory === "delivered")!;
    expect(deliveredStatus).toBeDefined();
    expect(backlogStatus).toBeDefined();
    expect(inProgressStatus).toBeDefined();
    expect(approvedStatus).toBeDefined();

    // 4. Owner creates 3 tasks in Acme Launch Film, assigned to the editor
    const [editorRow] = await dbHandle.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, editorEmail));
    const taskIds: string[] = [];
    for (const title of ["Cut v1", "Color pass", "Sound mix"]) {
      const tRes = await app.inject({
        method: "POST",
        url: "/api/v1/workspace/tasks",
        headers: tenantHeader,
        payload: {
          projectId: acmeProjectId,
          title,
          statusId: backlogStatus.id,
          assigneeId: editorRow!.id,
          priority: "high",
        },
      });
      expect(tRes.statusCode).toBe(201);
      taskIds.push((tRes.json() as { task: { id: string } }).task.id);
    }

    // 5. Keyset cursor pagination returns page 1 (limit 2) + page 2 (1 remaining)
    const page1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/tasks?projectId=${acmeProjectId}&limit=2`,
      headers: tenantHeader,
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json() as {
      tasks: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(page1.tasks).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspace/tasks?projectId=${acmeProjectId}&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
      headers: tenantHeader,
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json() as { tasks: Array<{ id: string }>; hasMore: boolean };
    expect(page2.tasks).toHaveLength(1);
    expect(page2.hasMore).toBe(false);

    // 6. The assigned editor starts the task (backlog -> in_progress, 200), but
    //    approved is set by the review flow: 409 SYSTEM_TRANSITION (§4.3, F9).
    const targetTaskId = taskIds[0]!;
    const editorValidMove = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/tasks/${targetTaskId}/move`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { statusId: inProgressStatus.id, position: 0, expectedRowVersion: 0 },
    });
    expect(editorValidMove.statusCode).toBe(200);
    const started = (editorValidMove.json() as { task: { rowVersion: number } }).task;
    expect(started.rowVersion).toBe(1);

    const editorForbiddenMove = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/tasks/${targetTaskId}/move`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: { statusId: approvedStatus.id, position: 0, expectedRowVersion: started.rowVersion },
    });
    expect(editorForbiddenMove.statusCode).toBe(409);
    expect(editorForbiddenMove.json()).toMatchObject({ code: "SYSTEM_TRANSITION", to: "approved" });

    // 7. D6: the owner cannot drag to approved either (409 SYSTEM_TRANSITION).
    const ownerApprove = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/tasks/${targetTaskId}/move`,
      headers: tenantHeader,
      payload: { statusId: approvedStatus.id, position: 0, expectedRowVersion: started.rowVersion },
    });
    expect(ownerApprove.statusCode).toBe(409);
    expect(ownerApprove.json()).toMatchObject({ code: "SYSTEM_TRANSITION" });

    // A fixture stands in for the review flow putting the task in approved.
    const [approvedFixture] = await dbHandle.db
      .update(tasks)
      .set({ statusId: approvedStatus.id })
      .where(eq(tasks.id, targetTaskId))
      .returning({ rowVersion: tasks.rowVersion });

    // The editor cannot move it out of approved (system-only return).
    const editorMoveOut = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/tasks/${targetTaskId}/move`,
      headers: { cookie: editorCookies, "x-workspace-slug": workspaceSlug },
      payload: {
        statusId: inProgressStatus.id,
        position: 0,
        expectedRowVersion: approvedFixture!.rowVersion,
      },
    });
    expect(editorMoveOut.statusCode).toBe(409);
    expect(editorMoveOut.json()).toMatchObject({ code: "SYSTEM_TRANSITION" });

    // The owner delivers it (approved -> delivered, `deliver`).
    const ownerDeliver = await app.inject({
      method: "POST",
      url: `/api/v1/workspace/tasks/${targetTaskId}/move`,
      headers: tenantHeader,
      payload: {
        statusId: deliveredStatus.id,
        position: 0,
        expectedRowVersion: approvedFixture!.rowVersion,
      },
    });
    expect(ownerDeliver.statusCode).toBe(200);
    expect((ownerDeliver.json() as { task: { rowVersion: number } }).task.rowVersion).toBe(
      approvedFixture!.rowVersion + 1,
    );

    // 8. Client Reviewer is denied on internal /projects and /tasks (403)
    const reviewerInternalProj = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/projects",
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(reviewerInternalProj.statusCode).toBe(403);

    // 9. Client Portal returns ONLY Acme's project and deliverables, masking internal fields
    const portalRes = await app.inject({
      method: "GET",
      url: "/api/v1/workspace/portal",
      headers: { cookie: reviewerCookies, "x-workspace-slug": workspaceSlug },
    });
    expect(portalRes.statusCode).toBe(200);
    const portalBody = portalRes.json() as {
      projects: Array<{ id: string; name: string }>;
      deliverables: Array<Record<string, unknown>>;
    };
    expect(portalBody.projects.map((p) => p.name)).toEqual(["Acme Launch Film"]);
    // Tasks are studio work: nothing of them reaches the portal.
    expect(portalBody.deliverables).toEqual([]);
    expect(portalRes.body).not.toContain(targetTaskId);
  });
});
