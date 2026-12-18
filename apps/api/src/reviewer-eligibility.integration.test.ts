/**
 * A6: a reviewer seat follows access (§5.8). Demoting, removing or un-granting
 * a user marks their seats on open requests `ineligible`, one way, and the rule
 * is evaluated again. Each route that bumps the permission epoch does this in
 * its own transaction.
 */
import { randomUUID } from "node:crypto";
import {
  auditLogs,
  clientProjectAccess,
  clients,
  deliverables,
  eq,
  generateId,
  inArray,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "pm2" | "pm3" | "editor" | "client" | "client2";

const PEOPLE = {
  pm: "project_manager",
  pm2: "project_manager",
  pm3: "project_manager",
  editor: "editor",
  client: "client_reviewer",
  client2: "client_reviewer",
} as const;

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const cookies = {} as Record<Who, string>;
const ids = {} as Record<Who, string>;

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
  const { db } = handle;
  for (const who of Object.keys(PEOPLE) as (keyof typeof PEOPLE)[]) {
    const email = `${who}@starship.test`;
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: HEADERS,
      payload: { name: who, email, password: PASSWORD },
    });
    const [user] = await db.update(users).set({ emailVerified: true }).where(eq(users.email, email)).returning();
    ids[who] = user!.id;
    await db.insert(workspaceMembers).values({
      id: `m-${who}`,
      workspaceId: "a",
      userId: user!.id,
      role: PEOPLE[who],
      clientId: who.startsWith("client") ? "client-a" : null,
    });
    cookies[who] = await signIn(email);
  }
  cookies.owner = await signIn("maya@starship.test");
  await db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
  await db.insert(workflowStatuses).values(
    (["in_progress", "in_review", "changes_requested", "approved"] as const).map((systemCategory, position) => ({
      id: `status-a-${systemCategory}`,
      workspaceId: "a",
      label: systemCategory,
      systemCategory,
      position: position + 1,
    })),
  );
  await analyzeTestDatabase();
}, 60_000);
afterAll(stopHarness);

const as = (who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who], ...(method === "POST" ? { "idempotency-key": randomUUID() } : {}) },
    ...(payload ? { payload } : {}),
  });

const grant = (who: "client" | "client2") =>
  handle.db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: `m-${who}`,
    projectId: "project-a",
  }).onConflictDoNothing();

async function world() {
  const taskId = generateId();
  const deliverableId = generateId();
  const versionId = generateId();
  await handle.db.insert(tasks).values({
    id: taskId, workspaceId: "a", projectId: "project-a", statusId: "status-a-in_progress",
    assigneeId: ids.editor, title: "Hero film",
  });
  await handle.db.insert(deliverables).values({
    id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name: "Hero", createdById: ids.editor,
  });
  await handle.db.insert(versions).values({
    id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/hero.mp4",
    uploadedBy: ids.editor, processingStatus: "ready", isClientVisible: true,
  });
  await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
  return { taskId, deliverableId, versionId };
}

const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
const json = (response: { json: () => unknown }) => response.json() as { reviewRequest: { id: string }; code?: string; reason?: string };
const requestRow = (id: string) => one(handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, id)));
const versionRow = (id: string) => one(handle.db.select().from(versions).where(eq(versions.id, id)));
const seatOf = async (requestId: string, who: Who) =>
  one(handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId)).then((rows) => rows.filter((r) => r.userId === ids[who])));
const actionsOn = async (requestId: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, requestId))).map((row) => row.action);

async function open(w: { versionId: string }, who: Who, body: object) {
  const version = await versionRow(w.versionId);
  const response = await as(who, "POST", `/videos/versions/${w.versionId}/review-requests`, {
    stage: "internal",
    expectedRowVersion: version.rowVersion,
    ...body,
  });
  expect(response.statusCode, response.body).toBe(201);
  return json(response).reviewRequest.id;
}

describe("seats follow access", () => {
  it("a PM who is demoted drops out, and the ALL request closes on the others' approvals", async () => {
    const w = await world();
    const requestId = await open(w, "owner", { rule: "all", reviewers: [{ userId: ids.pm }, { userId: ids.pm2 }] });
    expect((await as("pm", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" })).statusCode).toBe(201);
    expect((await requestRow(requestId)).status).toBe("open");

    const epoch = async () => (await one(handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.id, "m-pm2")))).permissionEpoch;
    const before = await epoch();
    const demoted = await as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" });
    expect(demoted.statusCode, demoted.body).toBe(200);
    expect(await epoch()).toBeGreaterThan(before);

    expect((await seatOf(requestId, "pm2")).state).toBe("ineligible");
    expect((await requestRow(requestId)).status).toBe("approved");
    expect((await versionRow(w.versionId)).reviewStatus).toBe("internal_approved");
    expect(await actionsOn(requestId)).toEqual(expect.arrayContaining(["review_request.reviewer_ineligible", "review_request.completed"]));

    // The demoted user is an editor on no project now: the request is gone from their view.
    const again = await as("pm2", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" });
    expect([again.statusCode, json(again).reason]).toEqual([404, "not_member"]);
    await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
  });

  it("a removed member's seat becomes ineligible", async () => {
    const w = await world();
    const requestId = await open(w, "owner", { rule: "all", reviewers: [{ userId: ids.pm }, { userId: ids.pm3 }] });
    await as("pm", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" });
    const removed = await as("owner", "DELETE", "/members/m-pm3");
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await seatOf(requestId, "pm3")).state).toBe("ineligible");
    expect((await requestRow(requestId)).status).toBe("approved");
  });

  it("an ANY client request stays open while one seat is left; with none left it stays open and is audited", async () => {
    const w = await world();
    await grant("client");
    await grant("client2");
    const internal = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    await as("pm2", "POST", `/review-requests/${internal}/decisions`, { decision: "approve" });
    const requestId = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }, { userId: ids.client2 }] });

    const first = await as("owner", "PUT", "/projects/project-a/client-access", { memberId: "m-client", granted: false });
    expect(first.statusCode, first.body).toBe(200);
    expect((await seatOf(requestId, "client")).state).toBe("ineligible");
    expect((await seatOf(requestId, "client2")).state).toBe("pending");
    expect((await requestRow(requestId)).status).toBe("open");
    expect(await actionsOn(requestId)).not.toContain("review_request.no_eligible_reviewers");

    const second = await as("owner", "PUT", "/members/m-client2/client-access", { projectIds: [] });
    expect(second.statusCode, second.body).toBe(200);
    expect((await seatOf(requestId, "client2")).state).toBe("ineligible");
    expect((await requestRow(requestId)).status).toBe("open");
    expect(await actionsOn(requestId)).toContain("review_request.no_eligible_reviewers");

    // Granting access again does not restore a seat (one way); a PM adds one with amend.
    await grant("client");
    expect((await seatOf(requestId, "client")).state).toBe("ineligible");
    const decided = await as("client", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" });
    expect([decided.statusCode, json(decided).reason]).toEqual([403, "not_assigned_reviewer"]);
  });

  it("removing a PM's project assignment leaves their seat: PMs work workspace-wide", async () => {
    const w = await world();
    const requestId = await open(w, "owner", { reviewers: [{ userId: ids.pm }] });
    const response = await as("owner", "PUT", "/projects/project-a/member-assignments", { memberId: "m-pm", assigned: false });
    expect(response.statusCode, response.body).toBe(200);
    expect((await seatOf(requestId, "pm")).state).toBe("pending");
    expect((await requestRow(requestId)).status).toBe("open");
    await handle.db.delete(clientProjectAccess).where(inArray(clientProjectAccess.memberId, ["m-none"]));
  });

  it("deleting the account closes the user's seats, revokes sessions and blocks sign-in", async () => {
    const w = await world();
    const requestId = await open(w, "owner", { rule: "all", reviewers: [{ userId: ids.pm }, { userId: ids.pm2 }] });
    await as("pm", "POST", `/review-requests/${requestId}/decisions`, { decision: "approve" });
    expect((await requestRow(requestId)).status).toBe("open");

    const deleted = await app.inject({ method: "DELETE", url: "/api/v1/me", headers: { ...HEADERS, cookie: cookies.pm2 } });
    expect(deleted.statusCode, deleted.body).toBe(200);

    expect((await seatOf(requestId, "pm2")).state).toBe("ineligible");
    expect((await requestRow(requestId)).status).toBe("approved");
    expect(await actionsOn(requestId)).toContain("review_request.reviewer_ineligible");

    // The old session no longer works, and the account cannot sign in again.
    const me = await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...HEADERS, cookie: cookies.pm2 } });
    expect(me.statusCode).toBe(401);
    const again = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: HEADERS,
      payload: { email: "pm2@starship.test", password: PASSWORD },
    });
    expect(again.statusCode, again.body).toBe(401);
    expect(again.headers["set-cookie"] ?? []).toHaveLength(0);
  });

  it("moving a project to another client makes the old client's seat ineligible", async () => {
    const w = await world();
    await grant("client");
    const internal = await open(w, "owner", { reviewers: [{ userId: ids.pm }] });
    await as("pm", "POST", `/review-requests/${internal}/decisions`, { decision: "approve" });
    const requestId = await open(w, "owner", { stage: "client", reviewers: [{ userId: ids.client }] });
    await handle.db.insert(clients).values({ id: "client-z", workspaceId: "a", name: "Zed Co" }).onConflictDoNothing();
    try {
      const moved = await as("owner", "PATCH", "/projects/project-a", { clientId: "client-z" });
      expect(moved.statusCode, moved.body).toBe(200);
      expect((await seatOf(requestId, "client")).state).toBe("ineligible");
      expect(await actionsOn(requestId)).toContain("review_request.no_eligible_reviewers");
    } finally {
      await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
    }
  });
});
