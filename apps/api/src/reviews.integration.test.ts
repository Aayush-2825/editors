/**
 * A6: request, decide, cancel and amend over HTTP, with the ANY/ALL rule, the
 * duties of §5.5, stale copies and what a guest still cannot do before B6.
 * Ledger rows and outbox events are A8; their tests are `it.todo` at the end.
 */
import { randomUUID } from "node:crypto";
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import {
  auditLogs,
  clientProjectAccess,
  deliverables,
  editorLedgerEntries,
  eq,
  generateId,
  inArray,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who = "owner" | "pm" | "pm2" | "editor" | "writer" | "client" | "client2";

const PEOPLE = {
  pm: "project_manager",
  pm2: "project_manager",
  editor: "editor",
  writer: "scriptwriter",
  client: "client_reviewer",
  client2: "client_reviewer",
} as const;

const HEADERS = { origin: "http://localhost:3000", "x-workspace-slug": "studio-a" };
const cookies = {} as Record<Who, string>;
const ids = {} as Record<Who, string>;
let inProgress = "";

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
  const [owner] = await db.select().from(users).where(eq(users.email, "maya@starship.test"));
  ids.owner = owner!.id;

  await db.update((await import("@repo/db/testing")).projects).set({ clientId: "client-a" }).where(
    eq((await import("@repo/db/testing")).projects.id, "project-a"),
  );
  await db.insert(clientProjectAccess).values({
    id: generateId(),
    workspaceId: "a",
    clientId: "client-a",
    memberId: "m-client",
    projectId: "project-a",
  });
  const assigned = await as("pm", "PUT", "/projects/project-a/member-assignments", { memberId: "m-editor", assigned: true });
  expect(assigned.statusCode).toBe(200);
  const categories = ["in_progress", "in_review", "changes_requested", "approved"] as const;
  await db.insert(workflowStatuses).values(
    categories.map((systemCategory, position) => ({
      id: `status-a-${systemCategory}`,
      workspaceId: "a",
      label: systemCategory,
      systemCategory,
      position: position + 1,
    })),
  );
  inProgress = "status-a-in_progress";
}, 60_000);
afterAll(stopHarness);

function as(who: Who, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, key: string | null = randomUUID()) {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { ...HEADERS, cookie: cookies[who], ...(key && method === "POST" ? { "idempotency-key": key } : {}) },
    ...(payload ? { payload } : {}),
  });
}

/** A ready version uploaded by `uploader`, on a task assigned to the editor. */
async function world(options: { uploader?: Who } = {}) {
  const taskId = generateId();
  const deliverableId = generateId();
  const versionId = generateId();
  await handle.db.insert(tasks).values({
    id: taskId,
    workspaceId: "a",
    projectId: "project-a",
    statusId: inProgress,
    assigneeId: ids.editor,
    title: "Hero film",
  });
  await handle.db.insert(deliverables).values({
    id: deliverableId,
    workspaceId: "a",
    projectId: "project-a",
    taskId,
    name: "Hero",
    createdById: ids[options.uploader ?? "editor"],
  });
  await handle.db.insert(versions).values({
    id: versionId,
    workspaceId: "a",
    deliverableId,
    versionNumber: 1,
    originalKey: "a/hero.mp4",
    uploadedBy: ids[options.uploader ?? "editor"],
    processingStatus: "ready",
    isClientVisible: true,
  });
  await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
  return { taskId, deliverableId, versionId };
}

const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
const versionRow = (id: string) => one(handle.db.select().from(versions).where(eq(versions.id, id)));
const requestRow = (id: string) => one(handle.db.select().from(reviewRequests).where(eq(reviewRequests.id, id)));
const deliverableRow = (id: string) => one(handle.db.select().from(deliverables).where(eq(deliverables.id, id)));
const decisionsOf = (requestId: string) =>
  handle.db.select().from(reviewDecisions).where(eq(reviewDecisions.requestId, requestId));
const category = async (taskId: string) => {
  const task = await one(handle.db.select().from(tasks).where(eq(tasks.id, taskId)));
  return (await one(handle.db.select().from(workflowStatuses).where(eq(workflowStatuses.id, task.statusId)))).systemCategory;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (response: { json: () => unknown }) => response.json() as Record<string, any>;

/** Opens a request as `who` and returns its id. */
async function open(
  w: { versionId: string },
  who: Who,
  body: { stage?: "internal" | "client"; rule?: "any" | "all"; isFinal?: boolean; reviewers: object[] },
) {
  const version = await versionRow(w.versionId);
  const response = await as(who, "POST", `/videos/versions/${w.versionId}/review-requests`, {
    stage: "internal",
    expectedRowVersion: version.rowVersion,
    ...body,
  });
  expect(response.statusCode, response.body).toBe(201);
  return json(response).reviewRequest.id as string;
}

const decide = (who: Who, requestId: string, body: object = { decision: "approve" }, key: string | null = randomUUID()) =>
  as(who, "POST", `/review-requests/${requestId}/decisions`, body, key);

describe("request review", () => {
  it("opens an internal request for the uploading editor and moves version, task and deliverable", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const response = await as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: version.rowVersion,
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = json(response);
    expect(body.reviewRequest).toMatchObject({ stage: "internal", rule: "any", isFinal: false, status: "open" });
    expect(body.version.reviewStatus).toBe("in_review");
    expect(body.task.category).toBe("in_review");
    expect((await deliverableRow(w.deliverableId)).status).toBe("in_review");
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, body.reviewRequest.id));
    expect(audit.map((row) => row.action)).toEqual(["review_request.created"]);
  });

  it("replays the same key and refuses a different body under it", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const key = randomUUID();
    const payload = { stage: "internal", reviewers: [{ userId: ids.pm }], expectedRowVersion: version.rowVersion };
    const first = await as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, payload, key);
    const again = await as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, payload, key);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(json(again).reviewRequest.id).toBe(json(first).reviewRequest.id);
    expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(1);
    const other = await as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, { ...payload, message: "x" }, key);
    expect(other.statusCode).toBe(422);
    const none = await as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, payload, null);
    expect(none.statusCode).toBe(400);
  });

  it("refuses roles, options, reviewers and states with the exact codes", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const base = { expectedRowVersion: version.rowVersion };
    const post = (who: Who, body: object) => as(who, "POST", `/videos/versions/${w.versionId}/review-requests`, body);

    expect((await post("editor", { ...base, stage: "client", reviewers: [{ userId: ids.client }] })).statusCode).toBe(403);
    // The scriptwriter is on no assignment of project-a, so cannot even see the version.
    expect((await post("writer", { ...base, stage: "internal", reviewers: [{ userId: ids.pm }] })).statusCode).toBe(404);
    expect((await post("client", { ...base, stage: "internal", reviewers: [{ userId: ids.pm }] })).statusCode).toBe(403);
    const allByEditor = await post("editor", { ...base, stage: "internal", rule: "all", reviewers: [{ userId: ids.pm }] });
    expect([allByEditor.statusCode, json(allByEditor).code]).toEqual([422, "REVIEW_OPTION_NOT_ALLOWED"]);
    for (const reviewers of [
      [{ userId: ids.editor }],
      [{ userId: ids.client }],
      [{ guestEmail: "gina@example.com" }],
      [{ userId: ids.writer }],
    ]) {
      const response = await post("pm2", { ...base, stage: "internal", reviewers });
      expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    }
    // The uploader is never a seat.
    const own = await world({ uploader: "pm" });
    const ownVersion = await versionRow(own.versionId);
    const uploader = await as("pm2", "POST", `/videos/versions/${own.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: ownVersion.rowVersion,
    });
    expect([uploader.statusCode, json(uploader).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);

    const stale = await post("editor", { stage: "internal", reviewers: [{ userId: ids.pm }], expectedRowVersion: version.rowVersion + 5 });
    expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);
    // Client stage straight from draft needs an internal approval first (D2).
    const early = await post("pm2", { ...base, stage: "client", reviewers: [{ userId: ids.client }] });
    expect([early.statusCode, json(early).code]).toEqual([409, "INVALID_TRANSITION"]);

    await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const fresh = await versionRow(w.versionId);
    const second = await post("editor", { stage: "internal", reviewers: [{ userId: ids.pm }], expectedRowVersion: fresh.rowVersion });
    expect([second.statusCode, json(second).code]).toEqual([409, "INVALID_TRANSITION"]);
  });

  it("an unassigned editor cannot see the version", async () => {
    const w = await world();
    await handle.db.delete(tasks).where(eq(tasks.id, "none"));
    const version = await versionRow(w.versionId);
    const response = await as("writer", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: version.rowVersion,
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("decide", () => {
  it("ANY: the first approval closes an internal request and returns the task to progress", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }, { userId: ids.pm2 }] });
    const response = await decide("pm", requestId);
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response).reviewRequest.status).toBe("approved");
    expect((await versionRow(w.versionId)).reviewStatus).toBe("internal_approved");
    expect(await category(w.taskId)).toBe("in_progress");
    expect(await decisionsOf(requestId)).toHaveLength(1);
  });

  it("two reviewers racing on an ANY request: one 201, one 409 REQUEST_CLOSED, one decision", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }, { userId: ids.pm2 }] });
    const results = await Promise.all([decide("pm", requestId), decide("pm2", requestId)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(json(results.find((r) => r.statusCode === 409)!).code).toBe("REQUEST_CLOSED");
    expect(await decisionsOf(requestId)).toHaveLength(1);
    expect((await requestRow(requestId)).status).toBe("approved");
  });

  it("a retry with the same key replays; a new key after closing is REQUEST_CLOSED", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const key = randomUUID();
    const first = await decide("pm", requestId, { decision: "approve" }, key);
    const replay = await decide("pm", requestId, { decision: "approve" }, key);
    expect([first.statusCode, replay.statusCode]).toEqual([201, 201]);
    const fresh = await decide("pm", requestId);
    expect([fresh.statusCode, json(fresh).code]).toEqual([409, "REQUEST_CLOSED"]);
    expect(await decisionsOf(requestId)).toHaveLength(1);
  });

  it("ALL: waits for every seat, bumps the request on each decision, and checks a sent row version", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    const before = await requestRow(requestId);
    const first = await decide("pm2", requestId, { decision: "approve", expectedRowVersion: before.rowVersion });
    expect(first.statusCode, first.body).toBe(201);
    expect(json(first).reviewRequest).toMatchObject({ status: "open", rowVersion: before.rowVersion + 1 });

    const stale = await decide("owner", requestId, { decision: "approve", expectedRowVersion: before.rowVersion });
    expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);
    const done = await decide("owner", requestId, { decision: "approve" });
    expect(done.statusCode, done.body).toBe(201);
    expect((await requestRow(requestId)).status).toBe("approved");
    const again = await decide("pm2", requestId);
    expect([again.statusCode, json(again).code]).toEqual([409, "REQUEST_CLOSED"]);
  });

  it("ALL: one request for changes closes it at once, and asks for a reason", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    const bare = await decide("pm2", requestId, { decision: "request_changes" });
    expect([bare.statusCode, json(bare).code]).toEqual([422, "REASON_REQUIRED"]);
    const reasoned = await decide("pm2", requestId, { decision: "request_changes", reason: "Colour is off" });
    expect(reasoned.statusCode, reasoned.body).toBe(201);
    expect((await requestRow(requestId)).status).toBe("changes_requested");
    expect((await versionRow(w.versionId)).reviewStatus).toBe("changes_requested");
    expect(await category(w.taskId)).toBe("changes_requested");
  });

  it("a decided seat on an open ALL request answers 409 ALREADY_DECIDED", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    const again = await decide("pm2", requestId);
    expect([again.statusCode, json(again).code]).toEqual([409, "ALREADY_DECIDED"]);
  });

  it("holds the duties of §5.5", async () => {
    const w = await world({ uploader: "pm" });
    const requestId = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const reason = async (response: { json: () => unknown; statusCode: number }) => [response.statusCode, json(response).reason];
    expect(await reason(await decide("pm", requestId))).toEqual([403, "separation_of_duties"]);
    expect(await reason(await decide("editor", requestId))).toEqual([403, "role"]);
    expect((await decide("writer", requestId)).statusCode).toBe(404);
    expect(await reason(await decide("owner", requestId))).toEqual([403, "not_assigned_reviewer"]);
    expect((await decide("client", requestId)).statusCode).toBe(404);
    expect(await decisionsOf(requestId)).toHaveLength(0);
    expect((await requestRow(requestId)).status).toBe("open");
  });

  it("a request for changes can rest on the reviewer's own open comment", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const note = await as("pm", "POST", `/videos/versions/${w.versionId}/comments`, { body: "Cut here", timestampMs: 0, frameNumber: 0 }, null);
    expect(note.statusCode, note.body).toBe(201);
    const response = await decide("pm", requestId, { decision: "request_changes" });
    expect(response.statusCode, response.body).toBe(201);
  });

  it("the client stage: a client approves, the version is approved, and no earning exists yet", async () => {
    const w = await world();
    const internal = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    expect((await decide("pm", internal)).statusCode).toBe(201);
    const clientRequest = await open(w, "pm2", { stage: "client", reviewers: [{ userId: ids.client }] });

    const outsider = await decide("client2", clientRequest);
    expect(outsider.statusCode).toBe(404);
    const stale = await decide("pm2", internal);
    expect([stale.statusCode, json(stale).code]).toEqual([409, "REQUEST_CLOSED"]);

    const response = await decide("client", clientRequest);
    expect(response.statusCode, response.body).toBe(201);
    expect(json(response)).toEqual({ version: { id: w.versionId, reviewStatus: "approved" } });
    expect((await versionRow(w.versionId)).reviewStatus).toBe("approved");
    expect((await deliverableRow(w.deliverableId)).status).toBe("approved");
    expect(await category(w.taskId)).toBe("approved");
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.deliverableId, w.deliverableId))).toHaveLength(0);
  });

  it("a stale internal tab cannot approve the client request opened later on the same version", async () => {
    const w = await world();
    const internal = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    await decide("pm", internal);
    await open(w, "pm2", { stage: "client", reviewers: [{ userId: ids.client }] });
    const response = await decide("pm", internal);
    expect([response.statusCode, json(response).code]).toEqual([409, "REQUEST_CLOSED"]);
  });
});

describe("guests before B6", () => {
  it("cannot decide: 401 without a session, 403 email_unverified with one, and nothing changes", async () => {
    const w = await world();
    const internal = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    await decide("pm", internal);
    const requestId = await open(w, "pm2", { stage: "client", reviewers: [{ guestEmail: "gina@example.com" }] });

    const link = await as("pm", "POST", "/share-links", {
      scope: "video",
      assetId: w.deliverableId,
      mode: "review",
      canApprove: true,
      canComment: true,
    }, null);
    expect(link.statusCode, link.body).toBe(201);
    const token = json(link).token as string;
    const url = `/api/v1/share/${token}/review-requests/${requestId}/decisions`;
    const headers = { origin: "http://localhost:3000", "idempotency-key": randomUUID() };

    const bare = await app.inject({ method: "POST", url, headers, payload: { decision: "approve" } });
    expect(bare.statusCode).toBe(401);

    const entered = await app.inject({
      method: "POST",
      url: `/api/v1/share/${token}/guest`,
      headers: { origin: "http://localhost:3000" },
      payload: { name: "Gina", email: "gina@example.com" },
    });
    expect(entered.statusCode, entered.body).toBe(200);
    const guestCookie = [entered.headers["set-cookie"] ?? []].flat().map((c) => c.split(";")[0]).join("; ");
    const denied = await app.inject({
      method: "POST",
      url,
      headers: { ...headers, cookie: guestCookie },
      payload: { decision: "approve" },
    });
    expect([denied.statusCode, json(denied).reason]).toEqual([403, "email_unverified"]);
    expect(await decisionsOf(requestId)).toHaveLength(0);
    expect((await requestRow(requestId)).status).toBe("open");
  });

  it("the old decide endpoints are gone", async () => {
    const staff = await as("pm", "POST", "/videos/versions/anything/review", { decision: "approve" });
    expect(staff.statusCode).toBe(404);
    const guest = await app.inject({ method: "POST", url: "/api/v1/share/token/versions/anything/review", payload: {} });
    expect(guest.statusCode).toBe(404);
  });
});

describe("cancel and amend", () => {
  it("the requester cancels and the version returns to draft; a client stage request returns it to internal_approved", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const row = await requestRow(requestId);
    expect((await as("pm2", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion + 3 }, null)).statusCode).toBe(409);
    expect((await as("client", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion }, null)).statusCode).toBe(404);
    expect((await as("writer", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion }, null)).statusCode).toBe(404);
    const done = await as("editor", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion }, null);
    expect(done.statusCode, done.body).toBe(200);
    expect(json(done)).toMatchObject({
      reviewRequest: { id: requestId, status: "cancelled", rowVersion: row.rowVersion + 1 },
      version: { id: w.versionId, reviewStatus: "draft" },
      task: { id: w.taskId, category: "in_progress" },
    });
    expect((await versionRow(w.versionId)).reviewStatus).toBe("draft");
    expect(await category(w.taskId)).toBe("in_progress");
    const closed = await as("editor", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: (await requestRow(requestId)).rowVersion }, null);
    expect([closed.statusCode, json(closed).code]).toEqual([409, "INVALID_TRANSITION"]);

    const v = await world();
    const internal = await open(v, "editor", { reviewers: [{ userId: ids.pm }] });
    await decide("pm", internal);
    const clientRequest = await open(v, "pm2", { stage: "client", reviewers: [{ userId: ids.client }] });
    const cancelled = await as("pm", "POST", `/review-requests/${clientRequest}/cancel`, { expectedRowVersion: (await requestRow(clientRequest)).rowVersion }, null);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(json(cancelled)).toMatchObject({
      reviewRequest: { id: clientRequest, status: "cancelled" },
      version: { id: v.versionId, reviewStatus: "internal_approved" },
    });
    expect((await versionRow(v.versionId)).reviewStatus).toBe("internal_approved");
  });

  it("amend adds a seat, refuses an ineligible one and a decided one, and can close an ALL request", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    const patch = (who: Who, body: object) => as(who, "PATCH", `/review-requests/${requestId}/reviewers`, body, null);
    const rv = async () => (await requestRow(requestId)).rowVersion;

    const bad = await patch("pm", { add: [{ userId: ids.editor }], expectedRowVersion: await rv() });
    expect([bad.statusCode, json(bad).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    expect((await patch("pm", { add: [{ userId: ids.pm2 }], expectedRowVersion: await rv() })).statusCode).toBe(422);
    expect((await patch("pm", { remove: ["x"], expectedRowVersion: (await rv()) + 9 })).statusCode).toBe(409);

    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    const decided = seats.find((s) => s.userId === ids.pm2)!;
    const pending = seats.find((s) => s.userId === ids.owner)!;
    const refused = await patch("pm", { remove: [decided.id], expectedRowVersion: await rv() });
    expect([refused.statusCode, json(refused).code]).toEqual([409, "SEAT_DECIDED"]);

    const removed = await patch("pm", { remove: [pending.id], add: [{ userId: ids.pm }], expectedRowVersion: await rv() });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(json(removed).reviewRequest.status).toBe("open");
    expect(json(removed).reviewRequest.reviewers.map((r: { userId: string }) => r.userId).sort()).toEqual([ids.pm, ids.pm2].sort());
    expect((await requestRow(requestId)).status).toBe("open");
    const last = (await handle.db.select().from(reviewRequestReviewers).where(inArray(reviewRequestReviewers.userId, [ids.pm])))
      .find((s) => s.requestId === requestId)!;
    const closing = await patch("pm", { remove: [last.id], expectedRowVersion: await rv() });
    expect(closing.statusCode, closing.body).toBe(200);
    expect(json(closing)).toMatchObject({
      reviewRequest: { id: requestId, status: "approved" },
      version: { id: w.versionId, reviewStatus: "internal_approved" },
      task: { id: w.taskId, category: "in_progress" },
    });
    expect((await requestRow(requestId)).status).toBe("approved");
    expect((await as("editor", "PATCH", `/review-requests/${requestId}/reviewers`, { add: [{ userId: ids.pm }], expectedRowVersion: await rv() }, null)).statusCode).toBe(403);
  });
});

describe("amend and ineligible seats", () => {
  it("removes an ineligible seat, and audits when only ineligible seats are left", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    const ownerSeat = seats.find((s) => s.userId === ids.owner)!;
    const pm2Seat = seats.find((s) => s.userId === ids.pm2)!;
    await handle.db.update(reviewRequestReviewers).set({ state: "ineligible" }).where(eq(reviewRequestReviewers.id, ownerSeat.id));
    const patch = async (body: object) =>
      as("pm", "PATCH", `/review-requests/${requestId}/reviewers`, { expectedRowVersion: (await requestRow(requestId)).rowVersion, ...body }, null);

    const leftOnlyIneligible = await patch({ remove: [pm2Seat.id] });
    expect(leftOnlyIneligible.statusCode, leftOnlyIneligible.body).toBe(200);
    expect((await requestRow(requestId)).status).toBe("open");
    const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, requestId));
    expect(audit.map((row) => row.action)).toContain("review_request.no_eligible_reviewers");

    const removed = await patch({ remove: [ownerSeat.id], add: [{ userId: ids.pm }] });
    expect(removed.statusCode, removed.body).toBe(200);
    const left = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    expect(left.map((s) => s.userId)).toEqual([ids.pm]);
  });

  it("still refuses to remove an ineligible seat that has already decided", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    expect((await decide("owner", requestId)).statusCode).toBe(201);
    const ownerSeat = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId)))
      .find((s) => s.userId === ids.owner)!;
    await handle.db.update(reviewRequestReviewers).set({ state: "ineligible" }).where(eq(reviewRequestReviewers.id, ownerSeat.id));
    const response = await as("pm", "PATCH", `/review-requests/${requestId}/reviewers`, {
      remove: [ownerSeat.id], expectedRowVersion: (await requestRow(requestId)).rowVersion,
    }, null);
    expect([response.statusCode, json(response).code]).toEqual([409, "SEAT_DECIDED"]);
  });
});

describe("what staff and clients read", () => {
  it("staff get openRequest with seats; a client's version response carries no seats or internal state", async () => {
    const w = await world();
    await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const staff = await as("pm", "GET", `/videos/versions/${w.versionId}`, undefined, null);
    expect(staff.statusCode, staff.body).toBe(200);
    expect(json(staff).openRequest).toMatchObject({ stage: "internal", status: "open" });
    expect(json(staff).openRequest.reviewers).toHaveLength(1);
    expect(json(staff)).not.toHaveProperty("approvals");
    const client = await as("client", "GET", `/videos/versions/${w.versionId}`, undefined, null);
    expect(json(client).openRequest ?? null).toBeNull();
    expect(client.body).not.toMatch(/"reviewers"|internal_approved|"requestedBy"/);
  });
});

describe("what clients and guests never see of a client-stage request", () => {
  it("portal, project list, version GET and the share view carry no seats or decisions", async () => {
    const w = await world();
    const internal = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    expect((await decide("pm", internal)).statusCode).toBe(201);
    const guestEmail = "secret-seat@example.com";
    const requestId = await open(w, "pm2", { stage: "client", reviewers: [{ userId: ids.client }, { guestEmail }] });
    const link = await as("pm", "POST", "/share-links", { scope: "video", assetId: w.deliverableId, mode: "review", canComment: true }, null);
    expect(link.statusCode, link.body).toBe(201);
    const token = json(link).token as string;

    const bodies: Record<string, string> = {
      versionGet: (await as("client", "GET", `/videos/versions/${w.versionId}`, undefined, null)).body,
      projectList: (await as("client", "GET", "/projects/project-a/videos", undefined, null)).body,
      portal: (await as("client", "GET", "/portal", undefined, null)).body,
      share: (await app.inject({ method: "GET", url: `/api/v1/share/${token}`, headers: { origin: "http://localhost:3000" } })).body,
    };
    for (const [name, body] of Object.entries(bodies)) {
      expect(body, name).toContain(w.versionId); // it is a real view of this version
      expect(body, name).not.toContain('"reviewers"');
      expect(body, name).not.toContain(guestEmail);
      expect(body, name).not.toContain(requestId.slice(0, 0) + '"state"');
    }
  });
});

describe("a seat cannot be given to someone being demoted", () => {
  it("request review waits for an uncommitted demotion and then refuses the seat", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE workspace_members SET role = 'editor' WHERE id = 'm-pm2'");
      let settled = false;
      const pending = as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, {
        stage: "internal",
        reviewers: [{ userId: ids.pm2 }],
        expectedRowVersion: version.rowVersion,
      }).then((response) => {
        settled = true;
        return response;
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(settled, "the request must wait on the member row").toBe(false);
      await client.query("COMMIT");
      const response = await pending;
      expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
      expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(0);
    } finally {
      client.release();
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
    }
  });

  it("racing request review against a real demotion never leaves an eligible-looking seat", async () => {
    for (let round = 0; round < 3; round++) {
      const w = await world();
      const version = await versionRow(w.versionId);
      const [asked, demoted] = await Promise.all([
        as("editor", "POST", `/videos/versions/${w.versionId}/review-requests`, {
          stage: "internal",
          reviewers: [{ userId: ids.pm2 }, { userId: ids.pm }],
          expectedRowVersion: version.rowVersion,
        }),
        as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
      ]);
      expect(demoted.statusCode, demoted.body).toBe(200);
      expect([201, 422]).toContain(asked.statusCode);
      if (asked.statusCode === 201) {
        const seat = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, json(asked).reviewRequest.id)))
          .find((row) => row.userId === ids.pm2)!;
        expect(seat.state).toBe("ineligible");
      }
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
    }
  });
});

describe("concurrent review work", () => {
  /** Two deliverables of one task, each with an open ALL request seating pm and pm2. */
  async function twoOnOneTask() {
    const taskId = generateId();
    await handle.db.insert(tasks).values({
      id: taskId, workspaceId: "a", projectId: "project-a", statusId: "status-a-in_review", assigneeId: ids.editor, title: "Pair",
    });
    const made: { versionId: string; requestId: string }[] = [];
    for (const name of ["A", "B"]) {
      const deliverableId = generateId();
      const versionId = generateId();
      await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name, createdById: ids.editor });
      await handle.db.insert(versions).values({
        id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: `a/${name}.mp4`,
        uploadedBy: ids.editor, processingStatus: "ready", reviewStatus: "in_review",
      });
      await handle.db.update(deliverables).set({ currentVersionId: versionId, status: "in_review" }).where(eq(deliverables.id, deliverableId));
      const requestId = generateId();
      await handle.db.insert(reviewRequests).values({
        id: requestId, workspaceId: "a", projectId: "project-a", deliverableId, versionId,
        stage: "internal", rule: "all", statusBefore: "draft", requestedBy: ids.editor,
      });
      await handle.db.insert(reviewRequestReviewers).values([
        { id: generateId(), workspaceId: "a", requestId, userId: ids.pm, guestEmail: null },
        { id: generateId(), workspaceId: "a", requestId, userId: ids.pm2, guestEmail: null },
      ]);
      made.push({ versionId, requestId });
    }
    return { taskId, made };
  }

  it("a demotion that reconciles two deliverables of one task does not deadlock with a decision on one of them", async () => {
    for (let round = 0; round < 4; round++) {
      const { made } = await twoOnOneTask();
      const [demoted, decided] = await Promise.all([
        as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
        decide("pm", made[1]!.requestId),
      ]);
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted.statusCode, demoted.body).toBe(200);
      expect(decided.statusCode, decided.body).toBe(201);
      for (const { requestId } of made) {
        const seat = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId)))
          .find((row) => row.userId === ids.pm2)!;
        expect(seat.state).toBe("ineligible");
      }
    }
  });

  it("two versions becoming ready at once leave the newest current and the older superseded", async () => {
    const w = await world();
    const repo = createRepository(handle.db).systemScope("a", "test: concurrent ready");
    const [v2, v3] = [generateId(), generateId()];
    for (const [id, n] of [[v2, 2], [v3, 3]] as const) {
      await handle.db.insert(versions).values({
        id, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: n, originalKey: `a/${n}.mp4`,
        uploadedBy: ids.editor, processingStatus: "processing",
      });
    }
    const results = await Promise.all([markVersionReady(repo, { versionId: v2 }), markVersionReady(repo, { versionId: v3 })]);
    expect(results).toEqual(["ready", "ready"]);
    expect((await deliverableRow(w.deliverableId)).currentVersionId).toBe(v3);
    expect((await versionRow(v2)).reviewStatus).toBe("superseded");
    expect((await versionRow(w.versionId)).reviewStatus).toBe("superseded");
    expect((await versionRow(v3)).reviewStatus).toBe("draft");
  });
});

describe("A8 consumers", () => {
  it.todo("request review writes review.requested to the outbox in the same transaction");
  it.todo("decide writes review.decided and review.completed");
  it.todo("a retried final decision creates no second earning (§12.1 step 11)");
  it.todo("an ALL request completed by seat ineligibility accrues the earning when final");
  it.todo("payable_editor_id null at final approval: no earning, PM Inbox item");
  it.todo("internal approval creates the PM 'Send to client' Inbox item");
  it.todo("no eligible reviewers left notifies the PM");
  it.todo("version ready notifies the uploader; supersede notifies the old request's reviewers");
});
