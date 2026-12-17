/**
 * A6: request, decide, cancel and amend over HTTP, with the ANY/ALL rule, the
 * duties of §5.5, stale copies and what a guest still cannot do before B6.
 * A8: outbox events, D6 earnings and the payable-editor route, then the Inbox
 * consumer (A8b), are at the end.
 */
import { randomUUID } from "node:crypto";
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import {
  and,
  auditLogs,
  clientProjectAccess,
  clients,
  deliverables,
  editorCompensationProfiles,
  emailDeliveries,
  notificationPreferences,
  notifications,
  processedEvents,
  editorLedgerEntries,
  eq,
  generateId,
  inArray,
  outboxEvents,
  projectMemberAssignments,
  projects,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  writtenByTransaction,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listReplayCandidates, markStaleEmailDeliveriesUnknown, reviveDeadEvents } from "@repo/db/outbox";
import { EMAIL_QUEUE, INBOX_QUEUE, replayEvents, TRANSCODE_QUEUE, type ReplayQueue } from "@repo/events";
import { parseConsumerEvent } from "@repo/events/consumers";
import { consumerEventOf, eventRows, inboxOf, runEmail, runInbox } from "../test/consume.js";
import { analyzeTestDatabase, app, handle, PASSWORD, startHarness, stopHarness } from "../test/fixtures.js";

type Who =
  | "owner"
  | "owner2"
  | "pm"
  | "pm2"
  | "editor"
  | "editor2"
  | "writer"
  | "client"
  | "client2"
  | "gone"
  | "gone2"
  | "leaver";

const PEOPLE = {
  owner2: "agency_owner",
  pm: "project_manager",
  pm2: "project_manager",
  editor: "editor",
  editor2: "editor",
  writer: "scriptwriter",
  gone: "project_manager",
  gone2: "project_manager",
  leaver: "project_manager",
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
  await analyzeTestDatabase();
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

  it("an unassigned scriptwriter cannot see the version", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const response = await as("writer", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: version.rowVersion,
    });
    expect([response.statusCode, json(response).code]).toEqual([404, "NOT_FOUND"]);
    expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(0);
  });

  it("an editor who is not assigned to the task cannot see the version", async () => {
    const w = await world();
    const version = await versionRow(w.versionId);
    const response = await as("editor2", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm }],
      expectedRowVersion: version.rowVersion,
    });
    expect([response.statusCode, json(response).code]).toEqual([404, "NOT_FOUND"]);
    expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(0);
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
    expect((await as("pm2", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion + 3 }, null)).json().code).toBe("STALE_RESOURCE");
    expect((await as("client", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion }, null)).json().code).toBe("NOT_FOUND");
    expect((await as("writer", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: row.rowVersion }, null)).json().code).toBe("NOT_FOUND");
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
    const duplicate = await patch("pm", { add: [{ userId: ids.pm2 }], expectedRowVersion: await rv() });
    expect([duplicate.statusCode, json(duplicate).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    const stale = await patch("pm", { remove: ["x"], expectedRowVersion: (await rv()) + 9 });
    expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);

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
      if (asked.statusCode !== 201) expect([asked.statusCode, json(asked).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
      else {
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

describe("one lock order (ARCHITECTURE §6.6)", () => {
  beforeAll(() => analyzeTestDatabase());

  /**
   * Two deliverables of one task. The first has an open request seating pm2 (and pm);
   * the second has a ready version and, when asked, an open request seating pm.
   */
  async function seatedPair(options: { secondOpen?: boolean; holder?: Who } = {}) {
    const holder = options.holder ?? "pm2";
    const taskId = generateId();
    await handle.db.insert(tasks).values({
      id: taskId, workspaceId: "a", projectId: "project-a", statusId: "status-a-in_review", assigneeId: ids.editor, title: "Pair",
    });
    const made: { deliverableId: string; versionId: string; requestId: string | null }[] = [];
    for (const [index, name] of ["A", "B"].entries()) {
      const deliverableId = generateId();
      const versionId = generateId();
      const open = index === 0 || options.secondOpen === true;
      await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-a", taskId, name, createdById: ids.editor });
      await handle.db.insert(versions).values({
        id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: `a/${name}.mp4`,
        uploadedBy: ids.editor, processingStatus: "ready", reviewStatus: open ? "in_review" : "draft",
      });
      await handle.db.update(deliverables).set({ currentVersionId: versionId, status: open ? "in_review" : "draft" }).where(eq(deliverables.id, deliverableId));
      let requestId: string | null = null;
      if (open) {
        requestId = generateId();
        await handle.db.insert(reviewRequests).values({
          id: requestId, workspaceId: "a", projectId: "project-a", deliverableId, versionId,
          stage: "internal", rule: "any", statusBefore: "draft", requestedBy: ids.editor,
        });
        await handle.db.insert(reviewRequestReviewers).values(
          (index === 0 ? [holder, "pm"] as const : (["pm"] as const)).map((who) => ({
            id: generateId(), workspaceId: "a", requestId: requestId!, userId: ids[who], guestEmail: null,
          })),
        );
      }
      made.push({ deliverableId, versionId, requestId });
    }
    return { taskId, first: made[0]!, second: made[1]! };
  }

  const seatState = async (requestId: string, who: Who) =>
    (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId))).find((row) => row.userId === ids[who])?.state;

  const askReview = async (versionId: string, reviewers: Who[]) =>
    as("owner", "POST", `/videos/versions/${versionId}/review-requests`, {
      stage: "internal",
      reviewers: reviewers.map((who) => ({ userId: ids[who] })),
      expectedRowVersion: (await versionRow(versionId)).rowVersion,
    });

  const amend = async (requestId: string, add: Who[]) =>
    as("owner", "PATCH", `/review-requests/${requestId}/reviewers`, {
      add: add.map((who) => ({ userId: ids[who] })),
      expectedRowVersion: (await requestRow(requestId)).rowVersion,
    }, null);

  const settle = <T extends { statusCode: number }>(response: Promise<T>) => {
    const state = { settled: false };
    return { state, done: response.then((value) => ((state.settled = true), value)) };
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** A demotion in flight: the member row is held and the task is wanted next, as reconcile does. */
  async function demotionWantingTask(taskId: string, whileHeld: () => Promise<void>) {
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("UPDATE workspace_members SET role = 'editor', permission_epoch = permission_epoch + 1 WHERE id = 'm-pm2'");
      await whileHeld();
      await client.query("SELECT id FROM tasks WHERE id = $1 FOR UPDATE", [taskId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }
  const restorePm2 = () => handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));

  it("request review takes the seat users' rows before the deliverable chain: no deadlock with a demotion", async () => {
    const pair = await seatedPair();
    let pending!: ReturnType<typeof askReview>;
    await demotionWantingTask(pair.taskId, async () => {
      pending = askReview(pair.second.versionId, ["pm2", "pm"]);
      await pause(500);
    });
    const asked = await pending;
    await restorePm2();
    expect([asked.statusCode, json(asked).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, pair.second.versionId))).toHaveLength(0);
  });

  it("amend takes the seat users' rows before the deliverable chain: no deadlock with a demotion", async () => {
    const pair = await seatedPair({ secondOpen: true });
    let pending!: ReturnType<typeof amend>;
    await demotionWantingTask(pair.taskId, async () => {
      pending = amend(pair.second.requestId!, ["pm2"]);
      await pause(500);
    });
    const response = await pending;
    await restorePm2();
    expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    expect(await seatState(pair.second.requestId!, "pm2")).toBeUndefined();
  });

  it.each([
    ["request review", async (pair: Awaited<ReturnType<typeof seatedPair>>) => askReview(pair.second.versionId, ["pm2", "pm"]), false],
    ["amend", async (pair: Awaited<ReturnType<typeof seatedPair>>) => amend(pair.second.requestId!, ["pm2"]), true],
  ] as const)("%s racing a real demotion of a user who already holds an open seat, looped", { timeout: 60_000 }, async (_name, act, secondOpen) => {
    for (let round = 0; round < 8; round++) {
      const pair = await seatedPair({ secondOpen });
      const [asked, demoted] = await Promise.all([act(pair), as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" })]);
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted.statusCode, demoted.body).toBe(200);
      if (asked.statusCode === 201 || asked.statusCode === 200) {
        const requestId = secondOpen ? pair.second.requestId! : json(asked).reviewRequest.id;
        expect(await seatState(requestId, "pm2")).toBe("ineligible");
      } else {
        expect([asked.statusCode, json(asked).code], asked.body).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
      }
      expect(await seatState(pair.first.requestId!, "pm2")).toBe("ineligible");
    }
  });

  it("two reconciles of one user across two deliverables do not deadlock", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const pair = await seatedPair({ secondOpen: true });
      await handle.db.insert(reviewRequestReviewers).values({
        id: generateId(), workspaceId: "a", requestId: pair.second.requestId!, userId: ids.pm2, guestEmail: null,
      });
      const [demoted, unassigned] = await Promise.all([
        as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }),
        as("owner", "PUT", "/projects/project-a/member-assignments", { memberId: "m-pm2", assigned: false }),
      ]);
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));
      expect(demoted.statusCode, demoted.body).toBe(200);
      expect(unassigned.statusCode, unassigned.body).toBe(200);
      expect(await seatState(pair.first.requestId!, "pm2")).toBe("ineligible");
      expect(await seatState(pair.second.requestId!, "pm2")).toBe("ineligible");
    }
  });

  it("PATCH /projects/:id re-reads the project under its lock: a concurrent client change is not written back", async () => {
    await handle.db.insert(clients).values({ id: "client-z", workspaceId: "a", name: "Zed Co" }).onConflictDoNothing();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE projects SET client_id = 'client-z' WHERE id = 'project-a'");
      const pending = as("owner", "PATCH", "/projects/project-a", { name: "Renamed while the client moves" });
      await pause(500);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
      const [project] = await handle.db.select().from(projects).where(eq(projects.id, "project-a"));
      expect(project!.clientId).toBe("client-z");
      expect(project!.name).toBe("Renamed while the client moves");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      await handle.db.update(projects).set({ clientId: "client-a" }).where(eq(projects.id, "project-a"));
    }
  });

  it("an account deleted while a request waits on its deliverable cannot be left holding a pending seat", async () => {
    const pair = await seatedPair({ holder: "gone2" });
    const client = await handle.pool.connect();
    let asked: ReturnType<typeof askReview> | undefined;
    let deleted: ReturnType<typeof as> | undefined;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [pair.second.deliverableId]);
      asked = askReview(pair.second.versionId, ["gone2", "pm"]);
      await pause(500);
      deleted = app.inject({ method: "DELETE", url: "/api/v1/me", headers: { ...HEADERS, cookie: cookies.gone2 } });
      await pause(500);
      await client.query("COMMIT");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    const [askedResponse, deletedResponse] = await Promise.all([asked!, deleted!]);
    expect(deletedResponse.statusCode, deletedResponse.body).toBe(200);
    if (askedResponse.statusCode !== 201) {
      expect([askedResponse.statusCode, json(askedResponse).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    }
    const seats = (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.userId, ids.gone2)));
    expect(seats.length).toBeGreaterThan(0);
    expect(seats.map((seat) => seat.state)).toEqual(seats.map(() => "ineligible"));
  });

  it("a deleted account cannot be given a seat, on request or on amend", async () => {
    const pair = await seatedPair({ secondOpen: true });
    await handle.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, ids.gone));
    const asked = await askReview(pair.first.versionId, ["gone"]);
    // The first deliverable already has an open request, so the version cannot open another;
    // use a fresh version for the request and the second request for the amend.
    expect([asked.statusCode, json(asked).code]).toEqual([409, "INVALID_TRANSITION"]);
    const fresh = await world();
    const requested = await askReview(fresh.versionId, ["gone"]);
    expect([requested.statusCode, json(requested).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    const amended = await amend(pair.second.requestId!, ["gone"]);
    expect([amended.statusCode, json(amended).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
  });

  it("request review waits for an account deletion in flight and then refuses the seat", async () => {
    const w = await world();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE users SET deleted_at = now() WHERE id = $1", [ids.pm]);
      const { state, done } = settle(askReview(w.versionId, ["pm"]));
      await pause(600);
      expect(state.settled, "the request must wait on the user row").toBe(false);
      await client.query("COMMIT");
      const response = await done;
      expect([response.statusCode, json(response).code]).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      await handle.db.update(users).set({ deletedAt: null }).where(eq(users.id, ids.pm));
    }
  });

  it("request review re-checks deletedAt under the deliverable lock", async () => {
    const w = await world();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [w.deliverableId]);
      const pending = askReview(w.versionId, ["pm"]);
      await pause(400);
      await client.query("UPDATE deliverables SET deleted_at = now() WHERE id = $1", [w.deliverableId]);
      await client.query("COMMIT");
      const response = await pending;
      expect([response.statusCode, json(response).code]).toEqual([404, "NOT_FOUND"]);
      expect(await handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, w.versionId))).toHaveLength(0);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("DELETE /projects/:id locks the project before its deliverables: no deadlock with request review", async () => {
    await handle.db.insert(projects).values({ id: "project-del", workspaceId: "a", name: "Doomed", clientId: "client-a" });
    const deliverableId = generateId();
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId: "project-del", name: "Gone", createdById: ids.editor });
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT id FROM projects WHERE id = 'project-del' FOR SHARE");
      const pending = as("owner", "DELETE", "/projects/project-del", undefined, null);
      await pause(500);
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [deliverableId]);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });


  /** A route that removes access must wait for the member row, as request review does by holding it FOR SHARE. */
  async function waitsOnMemberRow(memberId: string, table: "client_project_access" | "project_member_assignments", run: () => Promise<{ statusCode: number; body: string }>) {
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM workspace_members WHERE id = $1 FOR SHARE", [memberId]);
      const { state, done } = settle(run());
      await pause(600);
      expect(state.settled, "the route must wait on the member row").toBe(false);
      // It must not have deleted anything yet: a deleted row would still be locked by it.
      const probe = await client.query(`SELECT id FROM ${table} WHERE member_id = $1 FOR UPDATE NOWAIT`, [memberId]).then(
        (result) => result.rowCount,
        (error: Error) => error.message,
      );
      expect(probe, "the route took a grant or assignment row before the member row").toEqual(expect.any(Number));
      expect(probe, "the probe needs rows to be meaningful").toBeGreaterThan(0);
      await client.query("COMMIT");
      const response = await done;
      expect(response.statusCode, response.body).toBe(200);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }

  async function projectWithGrant(options: { approvedVersion?: boolean } = {}) {
    const projectId = generateId();
    await handle.db.insert(projects).values({ id: projectId, workspaceId: "a", name: `Race ${projectId.slice(0, 6)}`, clientId: "client-a" });
    await handle.db.insert(clientProjectAccess).values({ id: generateId(), workspaceId: "a", clientId: "client-a", memberId: "m-client2", projectId });
    await handle.db.insert(projectMemberAssignments).values({ id: generateId(), workspaceId: "a", projectId, memberId: "m-pm" });
    const deliverableId = generateId();
    const versionId = generateId();
    await handle.db.insert(deliverables).values({ id: deliverableId, workspaceId: "a", projectId, name: "Race", createdById: ids.editor });
    await handle.db.insert(versions).values({
      id: versionId, workspaceId: "a", deliverableId, versionNumber: 1, originalKey: "a/race.mp4",
      uploadedBy: ids.editor, processingStatus: "ready", reviewStatus: options.approvedVersion === false ? "draft" : "internal_approved",
    });
    await handle.db.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
    return { projectId, versionId };
  }

  const askClient = async (versionId: string) =>
    as("owner", "POST", `/videos/versions/${versionId}/review-requests`, {
      stage: "client",
      reviewers: [{ userId: ids.client2 }],
      expectedRowVersion: (await versionRow(versionId)).rowVersion,
    });

  it("PUT /members/:id/client-access locks the member row before deleting grants", async () => {
    await projectWithGrant();
    await waitsOnMemberRow("m-client2", "client_project_access", () => as("owner", "PUT", "/members/m-client2/client-access", { projectIds: [] }, null));
  });

  it("PUT /projects/:id/client-access (granted false) locks the member row before deleting the grant", async () => {
    const { projectId } = await projectWithGrant();
    await waitsOnMemberRow("m-client2", "client_project_access", () => as("owner", "PUT", `/projects/${projectId}/client-access`, { memberId: "m-client2", granted: false }, null));
  });

  it("PUT /projects/:id/member-assignments (assigned false) locks the member row before deleting the assignment", async () => {
    const { projectId } = await projectWithGrant();
    await waitsOnMemberRow("m-pm", "project_member_assignments", () => as("owner", "PUT", `/projects/${projectId}/member-assignments`, { memberId: "m-pm", assigned: false }, null));
  });

  it("DELETE /projects/:id locks the members holding grants or assignments before the project", async () => {
    const { projectId } = await projectWithGrant({ approvedVersion: false });
    await waitsOnMemberRow("m-client2", "client_project_access", () => as("owner", "DELETE", `/projects/${projectId}`, undefined, null));
  });

  it("DELETE /projects/:id racing request review on a project with grants never deadlocks, looped", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const { projectId, versionId } = await projectWithGrant();
      const [deleted, asked] = await Promise.all([as("owner", "DELETE", `/projects/${projectId}`, undefined, null), askClient(versionId)]);
      if (deleted.statusCode === 200) {
        expect([asked.statusCode, json(asked).code], asked.body).toEqual([404, "NOT_FOUND"]);
        expect(await handle.db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(0);
      } else {
        // A request that opened first is permanent history: the project is kept.
        expect([deleted.statusCode, asked.statusCode], `${deleted.body} ${asked.body}`).toEqual([409, 201]);
        expect(await handle.db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(1);
      }
    }
  });

  it("PUT /members/:id/client-access racing request review never deadlocks and leaves no live seat, looped", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const { versionId } = await projectWithGrant();
      const [put, asked] = await Promise.all([
        as("owner", "PUT", "/members/m-client2/client-access", { projectIds: [] }, null),
        askClient(versionId),
      ]);
      expect(put.statusCode, put.body).toBe(200);
      if (asked.statusCode === 201) expect(await seatState(json(asked).reviewRequest.id, "client2")).toBe("ineligible");
      else expect([asked.statusCode, json(asked).code], asked.body).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    }
  });

  describe("the last owner", () => {
    const mayaMemberId = async () =>
      (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, ids.owner)))[0]!.id;
    const ownerCount = async () =>
      (await handle.db.select().from(workspaceMembers).where(eq(workspaceMembers.role, "agency_owner"))).filter((row) => row.workspaceId === "a").length;

    it("two owners demoting each other: exactly one succeeds", { timeout: 60_000 }, async () => {
      const maya = await mayaMemberId();
      for (let round = 0; round < 5; round++) {
        const results = await Promise.all([
          as("owner", "PATCH", "/members/m-owner2/role", { role: "project_manager" }, null),
          as("owner2", "PATCH", `/members/${maya}/role`, { role: "project_manager" }, null),
        ]);
        const left = await ownerCount();
        await handle.db.update(workspaceMembers).set({ role: "agency_owner" }).where(inArray(workspaceMembers.id, [maya, "m-owner2"]));
        expect(results.filter((r) => r.statusCode === 200), results.map((r) => r.body).join(" ")).toHaveLength(1);
        expect(left).toBe(1);
        const loser = results.find((r) => r.statusCode !== 200)!;
        expect([
          [403, "FORBIDDEN"],
          [409, "LAST_OWNER_PROTECTED"],
        ]).toContainEqual([loser.statusCode, json(loser).code]);
      }
    });

    it("two owners removing each other: exactly one succeeds", { timeout: 60_000 }, async () => {
      const maya = await mayaMemberId();
      for (let round = 0; round < 5; round++) {
        const rows = await handle.db.select().from(workspaceMembers).where(inArray(workspaceMembers.id, [maya, "m-owner2"]));
        const results = await Promise.all([
          as("owner", "DELETE", "/members/m-owner2", undefined, null),
          as("owner2", "DELETE", `/members/${maya}`, undefined, null),
        ]);
        const left = await ownerCount();
        const present = await handle.db.select().from(workspaceMembers).where(inArray(workspaceMembers.id, [maya, "m-owner2"]));
        const missing = rows.filter((row) => !present.some((p) => p.id === row.id));
        if (missing.length > 0) await handle.db.insert(workspaceMembers).values(missing);
        expect(results.filter((r) => r.statusCode === 200), results.map((r) => r.body).join(" ")).toHaveLength(1);
        expect(left).toBe(1);
        const loser = results.find((r) => r.statusCode !== 200)!;
        expect([loser.statusCode, json(loser).code]).toEqual([409, "LAST_OWNER_PROTECTED"]);
      }
    });
  });

  it("DELETE /tasks/:id locks the task's deliverables before the task: no deadlock with a review command", async () => {
    const pair = await seatedPair();
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [pair.second.deliverableId]);
      const pending = as("owner", "DELETE", `/tasks/${pair.taskId}`, undefined, null);
      await pause(500);
      await client.query("SELECT id FROM tasks WHERE id = $1 FOR UPDATE", [pair.taskId]);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
      expect(await handle.db.select().from(tasks).where(eq(tasks.id, pair.taskId))).toHaveLength(0);
      const [kept] = await handle.db.select().from(deliverables).where(eq(deliverables.id, pair.second.deliverableId));
      expect(kept!.taskId).toBeNull();
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("delete version re-reads the deliverable and its versions under the lock", async () => {
    const w = await world();
    const pending2 = generateId();
    await handle.db.insert(versions).values({
      id: pending2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM deliverables WHERE id = $1 FOR UPDATE", [w.deliverableId]);
      const pending = as("owner", "DELETE", `/videos/versions/${pending2}`, undefined, null);
      await pause(500);
      // The transcode lands first: version 2 is ready and current, version 1 superseded.
      await client.query("UPDATE versions SET processing_status = 'ready' WHERE id = $1", [pending2]);
      await client.query("UPDATE versions SET review_status = 'superseded' WHERE id = $1", [w.versionId]);
      await client.query("UPDATE deliverables SET current_version_id = $1, row_version = row_version + 1 WHERE id = $2", [pending2, w.deliverableId]);
      await client.query("COMMIT");
      const response = await pending;
      expect(response.statusCode, response.body).toBe(200);
      expect((await deliverableRow(w.deliverableId)).currentVersionId).toBe(w.versionId);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("delete version racing a version becoming ready leaves current pointing at a ready version, looped", { timeout: 60_000 }, async () => {
    for (let round = 0; round < 6; round++) {
      const w = await world();
      const v2 = generateId();
      await handle.db.insert(versions).values({
        id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
        uploadedBy: ids.editor, processingStatus: "processing",
      });
      const repo = createRepository(handle.db).systemScope("a", "test: ready racing delete");
      const [deleted, readied] = await Promise.all([
        as("owner", "DELETE", `/videos/versions/${w.versionId}`, undefined, null),
        markVersionReady(repo, { versionId: v2 }),
      ]);
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(readied).toBe("ready");
      const current = (await deliverableRow(w.deliverableId)).currentVersionId;
      expect(current).toBe(v2);
      expect(await handle.db.select().from(versions).where(eq(versions.id, w.versionId))).toHaveLength(0);
    }
  });
});

describe("A8: outbox events and D6 earnings", () => {
  const PAY = 4200;
  beforeAll(async () => {
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    await handle.db
      .insert(editorCompensationProfiles)
      .values({ id: "profile-a8-editor", workspaceId: "a", userId: ids.editor, rateMode: "per_deliverable", rateCents: PAY, currency: "USD" })
      .onConflictDoUpdate({
        target: [editorCompensationProfiles.workspaceId, editorCompensationProfiles.userId],
        set: { rateMode: "per_deliverable", rateCents: PAY, currency: "USD" },
      });
    await analyzeTestDatabase();
  });

  /** A ready version whose deliverable pays the editor. */
  async function payable(payee: string | null = ids.editor) {
    const w = await world();
    await handle.db.update(deliverables).set({ payableEditorId: payee }).where(eq(deliverables.id, w.deliverableId));
    return w;
  }
  const eventsOf = (aggregateId: string) =>
    handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, aggregateId)).orderBy(outboxEvents.id);
  const earningsOf = (deliverableId: string) =>
    handle.db
      .select()
      .from(editorLedgerEntries)
      .where(and(eq(editorLedgerEntries.deliverableId, deliverableId), eq(editorLedgerEntries.entryType, "earning")));

  it("request review writes review.requested in the same transaction, with the request's seats", async () => {
    const w = await payable();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const events = await eventsOf(requestId);
    expect(events.map((e) => e.type)).toEqual(["review.requested"]);
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    expect(events[0]).toMatchObject({
      workspaceId: "a",
      aggregateType: "review_request",
      aggregateSeq: 0,
      status: "pending",
      actor: { kind: "member", id: ids.editor },
      payload: { requestId, versionId: w.versionId, stage: "internal", rule: "any", isFinal: false, seatIds: seats.map((x) => x.id) },
    });
  });

  it("decide writes review.decided then review.completed, at the request's new event_seq", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    const request = await requestRow(requestId);
    const events = await eventsOf(requestId);
    expect(events.map((e) => [e.type, e.aggregateSeq])).toEqual([
      ["review.requested", 0],
      ["review.decided", request.eventSeq],
      ["review.completed", request.eventSeq],
    ]);
    expect(events[1]!.payload).toMatchObject({ decision: "approve", outcome: "approved", decidedBy: { kind: "member", id: ids.pm2 } });
    expect(events[2]!.payload).toMatchObject({ outcome: "approved", isFinal: true, cause: "decision", earning: { status: "accrued" } });
  });

  it("a retried final decision creates one earning (§12.1 step 11)", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    const key = randomUUID();
    const first = await decide("pm2", requestId, { decision: "approve" }, key);
    const replay = await decide("pm2", requestId, { decision: "approve" }, key);
    const fresh = await decide("pm2", requestId);
    expect([first.statusCode, replay.statusCode, fresh.statusCode]).toEqual([201, 201, 409]);
    const earnings = await earningsOf(w.deliverableId);
    expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({ editorUserId: ids.editor, amountCents: PAY, reviewRequestId: requestId, createdById: ids.pm2 });
    expect((await eventsOf(requestId)).filter((e) => e.type === "review.completed")).toHaveLength(1);
  });

  it("a final approval of a newer version does not pay again", async () => {
    const w = await payable();
    const first = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", first)).statusCode).toBe(201);
    const v2 = generateId();
    await handle.db.insert(versions).values({
      id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const repo = createRepository(handle.db).systemScope("a", "test: v2 ready");
    expect(await markVersionReady(repo, { versionId: v2 })).toBe("ready");
    expect((await eventsOf(v2)).map((e) => e.type)).toEqual(["version.ready"]);

    const second = await open({ versionId: v2 }, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", second)).statusCode).toBe(201);
    expect((await requestRow(second)).status).toBe("approved");
    expect(await earningsOf(w.deliverableId)).toHaveLength(1);
    const completed = (await eventsOf(second)).find((e) => e.type === "review.completed")!;
    expect(completed.payload).toMatchObject({ earning: { status: "already_paid", payeeUserId: ids.editor } });
  });

  it("two final approvals of the same deliverable racing pay once", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    const results = await Promise.all([decide("pm2", requestId), decide("owner", requestId)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(await earningsOf(w.deliverableId)).toHaveLength(1);
  });

  it("an ALL request completed by a seat going ineligible accrues the earning when final", async () => {
    const w = await payable();
    const requestId = await open(w, "pm", { rule: "all", isFinal: true, reviewers: [{ userId: ids.owner }, { userId: ids.leaver }] });
    expect((await decide("owner", requestId)).statusCode).toBe(201);
    expect((await requestRow(requestId)).status).toBe("open");
    expect(await earningsOf(w.deliverableId)).toHaveLength(0);

    const removed = await as("owner", "DELETE", "/members/m-leaver");
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await requestRow(requestId)).status).toBe("approved");
    const earnings = await earningsOf(w.deliverableId);
    expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({ editorUserId: ids.editor, createdById: ids.owner });
    const completed = (await eventsOf(requestId)).find((e) => e.type === "review.completed")!;
    expect(completed.payload).toMatchObject({ cause: "seat_ineligible", earning: { status: "accrued" } });
  });

  it("no payee at final approval: no earning, and review.completed says no_payee", async () => {
    const w = await payable(null);
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    expect(await earningsOf(w.deliverableId)).toHaveLength(0);
    const completed = (await eventsOf(requestId)).find((e) => e.type === "review.completed")!;
    expect(completed.payload).toMatchObject({ earning: { status: "no_payee", payeeUserId: null } });
  });

  describe("§6.1: what commits in one transaction (audit completeness)", () => {
    const xmins = async (table: string, ids: readonly (string | bigint)[]) => {
      expect(ids.length).toBeGreaterThan(0);
      const found = await writtenByTransaction(handle.db, table, ids);
      expect(found).toHaveLength(ids.length);
      return found;
    };
    const auditIds = async (targetId: string, actions: readonly string[]) => {
      const rows = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, targetId));
      const picked = rows.filter((row) => actions.includes(row.action));
      expect(picked.map((row) => row.action).sort()).toEqual([...actions].sort());
      return picked.map((row) => row.id);
    };

    it("request review: request, seats, version, audit and review.requested", async () => {
      const w = await payable();
      const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
      const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
      const events = await eventsOf(requestId);
      const all = [
        ...(await xmins("review_requests", [requestId])),
        ...(await xmins("review_request_reviewers", seats.map((seat) => seat.id))),
        ...(await xmins("versions", [w.versionId])),
        ...(await xmins("audit_logs", await auditIds(requestId, ["review_request.created"]))),
        ...(await xmins("outbox_events", events.map((event) => event.id))),
      ];
      expect(new Set(all).size).toBe(1);
    });

    it("final approval: decision, request, version, deliverable, ledger earning, audit rows and events", async () => {
      const w = await payable();
      const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
      expect((await decide("pm2", requestId)).statusCode).toBe(201);
      const [earning] = await earningsOf(w.deliverableId);
      const decisions = await decisionsOf(requestId);
      const events = (await eventsOf(requestId)).filter((event) => event.type !== "review.requested");
      expect(events.map((event) => event.type)).toEqual(["review.decided", "review.completed"]);
      const all = [
        ...(await xmins("review_decisions", decisions.map((d) => d.id))),
        ...(await xmins("review_requests", [requestId])),
        ...(await xmins("versions", [w.versionId])),
        ...(await xmins("deliverables", [w.deliverableId])),
        ...(await xmins("editor_ledger_entries", [earning!.id])),
        ...(await xmins("audit_logs", await auditIds(requestId, ["review_request.decided", "review_request.completed"]))),
        ...(await xmins("audit_logs", await auditIds(earning!.id, ["ledger.earning_accrued"]))),
        ...(await xmins("outbox_events", events.map((event) => event.id))),
      ];
      expect(new Set(all).size).toBe(1);
    });
  });

  describe("PUT /deliverables/:deliverableId/payable-editor", () => {
    const put = (who: Who, deliverableId: string, body: object) =>
      as(who, "PUT", `/deliverables/${deliverableId}/payable-editor`, body);

    it("is for the owner and PMs only: the assigned editor and the client who sees it 403, a writer outside the project 404", async () => {
      const w = await payable(null);
      const { rowVersion } = await deliverableRow(w.deliverableId);
      for (const [who, status] of [["editor", 403], ["writer", 404], ["client", 403]] as const) {
        const response = await put(who, w.deliverableId, { userId: ids.editor, expectedRowVersion: rowVersion });
        expect(response.statusCode, `${who} ${response.body}`).toBe(status);
      }
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();
    });

    it("sets the payee, audits it and writes deliverable.payable_editor_changed", async () => {
      const w = await payable(null);
      const before = await deliverableRow(w.deliverableId);
      const response = await put("pm", w.deliverableId, { userId: ids.editor, expectedRowVersion: before.rowVersion });
      expect(response.statusCode, response.body).toBe(200);
      expect(json(response)).toEqual({
        deliverable: { id: w.deliverableId, payableEditorId: ids.editor, rowVersion: before.rowVersion + 1 },
        earning: null,
      });
      const audit = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, w.deliverableId));
      expect(audit.map((row) => row.action)).toContain("deliverable.payable_editor_changed");
      const [event] = (await eventsOf(w.deliverableId)).filter((e) => e.type === "deliverable.payable_editor_changed");
      expect(event!.payload).toMatchObject({ from: null, to: ids.editor, earning: null });
    });

    it("needs a payee who can see the deliverable: assigned to the project or to its task (Q1)", async () => {
      // editor2 is an editor of the workspace, but neither on project-a nor on this task.
      const w = await payable(null);
      const unassigned = await put("pm", w.deliverableId, {
        userId: ids.editor2,
        expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
      });
      expect([unassigned.statusCode, json(unassigned).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();

      // Assigned to the deliverable's task, they can see it.
      await handle.db.update(tasks).set({ assigneeId: ids.editor2 }).where(eq(tasks.id, w.taskId));
      const tasked = await put("pm", w.deliverableId, {
        userId: ids.editor2,
        expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
      });
      expect(tasked.statusCode, tasked.body).toBe(200);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBe(ids.editor2);
    });

    it("refuses a payee who is not an editor (422) and a stale copy (409 STALE_RESOURCE)", async () => {
      const w = await payable(null);
      const { rowVersion } = await deliverableRow(w.deliverableId);
      const writer = await put("pm", w.deliverableId, { userId: ids.writer, expectedRowVersion: rowVersion });
      expect([writer.statusCode, json(writer).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      const stranger = await put("pm", w.deliverableId, { userId: randomUUID(), expectedRowVersion: rowVersion });
      expect([stranger.statusCode, json(stranger).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      const stale = await put("pm", w.deliverableId, { userId: ids.editor, expectedRowVersion: rowVersion + 5 });
      expect([stale.statusCode, json(stale).code]).toEqual([409, "STALE_RESOURCE"]);
    });

    it("is refused while the workspace is read_only (403), and changes nothing", async () => {
      const w = await payable(null);
      await handle.db.update(workspaces).set({ status: "read_only" }).where(eq(workspaces.id, "a"));
      try {
        const response = await put("owner", w.deliverableId, {
          userId: ids.editor,
          expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
        });
        expect(response.statusCode, response.body).toBe(403);
      } finally {
        await handle.db.update(workspaces).set({ status: "active" }).where(eq(workspaces.id, "a"));
      }
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();
      expect((await eventsOf(w.deliverableId)).filter((e) => e.type === "deliverable.payable_editor_changed")).toHaveLength(0);
    });

    it("clears the payee with userId: null", async () => {
      const w = await payable(ids.editor);
      const before = await deliverableRow(w.deliverableId);
      const response = await put("pm", w.deliverableId, { userId: null, expectedRowVersion: before.rowVersion });
      expect(response.statusCode, response.body).toBe(200);
      expect(json(response)).toEqual({
        deliverable: { id: w.deliverableId, payableEditorId: null, rowVersion: before.rowVersion + 1 },
        earning: null,
      });
      const [event] = (await eventsOf(w.deliverableId)).filter((e) => e.type === "deliverable.payable_editor_changed");
      expect(event!.payload).toMatchObject({ from: ids.editor, to: null, earning: null });
    });

    it("refuses an editor of another workspace (422), even one who exists and is an editor there", async () => {
      const w = await payable(null);
      const outsider = generateId();
      await handle.db.insert(users).values({ id: outsider, name: "Bea", email: `bea-${outsider}@b.test`, emailVerified: true });
      await handle.db.insert(workspaceMembers).values({ id: `m-b-${outsider}`, workspaceId: "b", userId: outsider, role: "editor" });
      const response = await put("owner", w.deliverableId, {
        userId: outsider,
        expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
      });
      expect([response.statusCode, json(response).code]).toEqual([422, "PAYEE_NOT_EDITOR"]);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBeNull();
    });

    it("racing a final approval pays exactly once, whichever commits first", async () => {
      for (let round = 0; round < 3; round++) {
        const w = await payable(null);
        const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
        const rowVersion = (await deliverableRow(w.deliverableId)).rowVersion;
        const [set, decided] = await Promise.all([
          put("owner", w.deliverableId, { userId: ids.editor, expectedRowVersion: rowVersion }),
          decide("pm2", requestId),
        ]);
        expect(decided.statusCode, decided.body).toBe(201);
        if (set.statusCode !== 200) {
          // The approval committed first and moved the deliverable: the client retries with the fresh copy.
          expect([set.statusCode, json(set).code]).toEqual([409, "STALE_RESOURCE"]);
          const retried = await put("owner", w.deliverableId, {
            userId: ids.editor,
            expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion,
          });
          expect(retried.statusCode, retried.body).toBe(200);
          expect(json(retried).earning).toMatchObject({ status: "accrued" });
        }
        const earnings = await earningsOf(w.deliverableId);
        expect(earnings).toHaveLength(1);
        expect(earnings[0]).toMatchObject({ editorUserId: ids.editor, reviewRequestId: requestId, amountCents: PAY });
      }
    });

    it("pays a final approval that had no payee once one is set, then fixes the payee (409 EARNING_ACCRUED)", async () => {
      const w = await payable(null);
      const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
      expect((await decide("pm2", requestId)).statusCode).toBe(201);
      expect(await earningsOf(w.deliverableId)).toHaveLength(0);

      const set = await put("owner", w.deliverableId, { userId: ids.editor, expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion });
      expect(set.statusCode, set.body).toBe(200);
      const earnings = await earningsOf(w.deliverableId);
      expect(earnings).toHaveLength(1);
      expect(json(set).earning).toEqual({ status: "accrued", ledgerEntryId: earnings[0]!.id, payeeUserId: ids.editor });
      expect(earnings[0]).toMatchObject({ reviewRequestId: requestId, createdById: ids.owner, amountCents: PAY });

      const change = await put("owner", w.deliverableId, { userId: ids.editor2, expectedRowVersion: (await deliverableRow(w.deliverableId)).rowVersion });
      expect([change.statusCode, json(change).code]).toEqual([409, "EARNING_ACCRUED"]);
      expect((await deliverableRow(w.deliverableId)).payableEditorId).toBe(ids.editor);
    });
  });
});

describe("A8b: Inbox consumers", () => {
  beforeAll(async () => {
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    await analyzeTestDatabase();
  });

  const aggregatesOf = async (w: { versionId: string }, requestId: string) => [requestId, w.versionId];

  it("payable_editor_id null at final approval creates a PM Inbox item", async () => {
    const w = await world();
    await handle.db.update(deliverables).set({ payableEditorId: null }).where(eq(deliverables.id, w.deliverableId));
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    expect(await handle.db.select().from(editorLedgerEntries).where(eq(editorLedgerEntries.deliverableId, w.deliverableId))).toHaveLength(0);

    await runInbox(handle, await aggregatesOf(w, requestId));
    const missing = await inboxOf(handle, ids.pm, "payable_editor_missing");
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ workspaceId: "a", targetType: "review_request", targetId: requestId, projectId: "project-a" });
    expect(missing[0]!.sourceEventId).not.toBeNull();
    // The decider is the actor: nothing for themselves. The uploader hears the outcome.
    expect((await inboxOf(handle, ids.pm2)).map((n) => n.type)).toEqual(["review_requested"]);
    expect(await inboxOf(handle, ids.editor, "review_decided")).toHaveLength(1);
  });

  it("internal approval creates the PM 'Send to client' Inbox item", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    await runInbox(handle, await aggregatesOf(w, requestId));
    // Nobody is assigned as PM to project-a and the requester is an editor, so the owners are told.
    const ready = await inboxOf(handle, ids.owner, "send_to_client_ready");
    expect(ready.filter((n) => n.targetId === requestId)).toHaveLength(1);
    expect(ready.find((n) => n.targetId === requestId)!.linkUrl).toBe(`/projects/project-a/videos/${w.versionId}`);
    // The seat holder saw the request; the editor who asked hears the approval.
    expect((await inboxOf(handle, ids.pm2, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);
    expect((await inboxOf(handle, ids.editor, "review_decided")).filter((n) => n.targetId === requestId)).toHaveLength(1);
  });

  it("no eligible reviewers left notifies the PM", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner2 }] });
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    const otherSeat = seats.find((seat) => seat.userId === ids.owner2)!;
    const pm2Seat = seats.find((seat) => seat.userId === ids.pm2)!;
    await handle.db.update(reviewRequestReviewers).set({ state: "ineligible" }).where(eq(reviewRequestReviewers.id, otherSeat.id));
    const version = await requestRow(requestId);
    const removed = await as("owner", "PATCH", `/review-requests/${requestId}/reviewers`, { remove: [pm2Seat.id], expectedRowVersion: version.rowVersion }, null);
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await eventRows(handle, [requestId])).map((e) => e.type)).toContain("review.no_eligible_reviewers");

    await runInbox(handle, [requestId]);
    const told = (await inboxOf(handle, ids.pm, "no_eligible_reviewers")).filter((n) => n.targetId === requestId);
    expect(told).toHaveLength(1);
  });

  it("version ready notifies the uploader; supersede notifies the old request's reviewers", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    const v2 = generateId();
    await handle.db.insert(versions).values({
      id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const repo = createRepository(handle.db).systemScope("a", "test: v2 ready");
    expect(await markVersionReady(repo, { versionId: v2 })).toBe("ready");
    await runInbox(handle, [requestId, v2, w.versionId]);

    const ready = (await inboxOf(handle, ids.editor, "version_ready")).filter((n) => n.targetId === v2);
    expect(ready).toHaveLength(1);
    expect(ready[0]!.title).toBe("Version 2 is ready");
    const closed = (await inboxOf(handle, ids.pm, "review_closed")).filter((n) => n.targetId === requestId);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.body).toContain("replaced by a newer version");
  });

  it("a client seat gets a client link and text with no internal state", async () => {
    const w = await world();
    const internal = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", internal)).statusCode).toBe(201);
    const version = await versionRow(w.versionId);
    const asked = await as("pm", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "client",
      reviewers: [{ userId: ids.client }],
      expectedRowVersion: version.rowVersion,
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const requestId = json(asked).reviewRequest.id as string;
    await runInbox(handle, [requestId]);
    const [item] = (await inboxOf(handle, ids.client, "review_requested")).filter((n) => n.targetId === requestId);
    expect(item).toBeDefined();
    expect(item!.linkUrl).toBe(`/portal/videos/${w.versionId}`);
    expect(`${item!.title} ${item!.body}`).not.toMatch(/internal|in_review|changes_requested/i);
  });

  it("skips a seat holder who lost access before delivery (F10)", async () => {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm }] });
    await handle.db.update(workspaceMembers).set({ role: "editor" }).where(eq(workspaceMembers.id, "m-pm"));
    try {
      await runInbox(handle, [requestId]);
      // An editor not assigned to the task can no longer see the request.
      expect((await inboxOf(handle, ids.pm, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(0);
    } finally {
      await handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm"));
    }
  });
});

describe("A8b: duplicate delivery", () => {
  const processedOf = (consumer: string, aggregateIds: string[]) =>
    eventRows(handle, aggregateIds).then(async (rows) => {
      const all = await handle.db.select().from(processedEvents).where(eq(processedEvents.consumer, consumer));
      return all.filter((p) => rows.some((r) => r.id === p.eventId));
    });
  const notificationsOf = (requestId: string) =>
    handle.db.select().from(notifications).where(eq(notifications.targetId, requestId));

  /** A request whose approval produces Inbox rows and emails. */
  async function approved() {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    return { w, requestId };
  }

  it("Inbox: a second delivery in sequence changes nothing", async () => {
    const { requestId } = await approved();
    const first = await runInbox(handle, [requestId]);
    const rows = await notificationsOf(requestId);
    expect(rows.length).toBeGreaterThan(0);
    expect(first.every((r) => r.processed)).toBe(true);
    const again = await runInbox(handle, [requestId]);
    expect(again.every((r) => !r.processed && r.inserted === 0)).toBe(true);
    expect(await notificationsOf(requestId)).toHaveLength(rows.length);
    expect(await processedOf("inbox", [requestId])).toHaveLength(first.length);
  });

  it("Inbox: two deliveries at once leave one processed row and one set of notifications", async () => {
    const { requestId } = await approved();
    const [a, b] = await Promise.all([runInbox(handle, [requestId]), runInbox(handle, [requestId])]);
    const events = await eventRows(handle, [requestId]);
    // Each event is processed by exactly one of the two runs.
    expect(a.filter((r) => r.processed).length + b.filter((r) => r.processed).length).toBe(events.length);
    expect(await processedOf("inbox", [requestId])).toHaveLength(events.length);
    const rows = await notificationsOf(requestId);
    const keys = rows.map((n) => `${n.userId}:${n.type}:${n.sourceEventId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("Inbox: the unique index stops a duplicate row even without a processed row", async () => {
    const { requestId } = await approved();
    await runInbox(handle, [requestId]);
    const before = await notificationsOf(requestId);
    await handle.db.delete(processedEvents).where(eq(processedEvents.consumer, "inbox"));
    const again = await runInbox(handle, [requestId]);
    expect(again.every((r) => r.processed && r.inserted === 0)).toBe(true);
    expect(await notificationsOf(requestId)).toHaveLength(before.length);
  });

  it("Inbox: publishes one badge update per new row, after commit", async () => {
    const { requestId } = await approved();
    const published: { channel: string; userId: string }[] = [];
    await runInbox(handle, [requestId], async (channel, message) => {
      published.push({ channel, userId: JSON.parse(message).userId });
    });
    const rows = await notificationsOf(requestId);
    expect(published).toHaveLength(rows.length);
    expect(published.every((p) => p.channel === "codec:notifications")).toBe(true);
    await runInbox(handle, [requestId], async () => {
      throw new Error("must not publish a duplicate");
    });
  });

  const sink = () => {
    const sent: { deliveryId: string; userId: string }[] = [];
    return { sent, deliver: async (mail: { deliveryId: string; userId: string }) => (sent.push(mail), { messageId: mail.deliveryId }) };
  };
  const deliveriesOf = (requestId: string) =>
    eventRows(handle, [requestId]).then(async (rows) =>
      (await handle.db.select().from(emailDeliveries)).filter((d) => rows.some((r) => r.id === d.eventId)),
    );

  it("email: a duplicate delivery sends once, in sequence and in parallel", async () => {
    const { requestId } = await approved();
    const { sent, deliver } = sink();
    await runEmail(handle, [requestId], deliver);
    const once = sent.length;
    expect(once).toBeGreaterThan(0);
    await runEmail(handle, [requestId], deliver);
    expect(sent).toHaveLength(once);

    const parallel = await approved();
    const other = sink();
    await Promise.all([runEmail(handle, [parallel.requestId], other.deliver), runEmail(handle, [parallel.requestId], other.deliver)]);
    expect(other.sent).toHaveLength(once);
    const rows = await deliveriesOf(parallel.requestId);
    expect(rows.every((r) => r.status === "sent")).toBe(true);
    expect(new Set(rows.map((r) => `${r.eventId}:${r.recipient}:${r.template}`)).size).toBe(rows.length);
    expect(await processedOf("email", [parallel.requestId])).toHaveLength(2);
  });

  it("email: a failed send is retried alone and is not recorded as processed until every mail is final", async () => {
    const { requestId } = await approved();
    let calls = 0;
    const failing = async (mail: { deliveryId: string }) => {
      calls++;
      if (calls === 1) throw new Error("smtp down");
      return { messageId: mail.deliveryId };
    };
    const rows = await eventRows(handle, [requestId], ["review.requested"]);
    await expect(runEmail(handle, [requestId], failing)).rejects.toThrow(/failed: smtp down/);
    const [failed] = await deliveriesOf(requestId);
    expect(failed).toMatchObject({ status: "failed", attempts: 1 });
    expect(await processedOf("email", [requestId])).toHaveLength(0);

    const ok = sink();
    await runEmail(handle, [requestId], ok.deliver);
    const final = await deliveriesOf(requestId);
    expect(final.every((d) => d.status === "sent")).toBe(true);
    expect(final.find((d) => d.id === failed!.id)!.attempts).toBe(2);
    expect(rows.length).toBe(1);
    expect(await processedOf("email", [requestId])).toHaveLength(2);
  });

  it("email: a crash in sending is never resent; reconciliation marks it unknown", async () => {
    const { requestId } = await approved();
    const { sent, deliver } = sink();
    // The worker claimed the row and died before the mark.
    const [requested] = await eventRows(handle, [requestId], ["review.requested"]);
    await handle.db.insert(emailDeliveries).values({
      id: generateId(), workspaceId: "a", eventId: requested!.id, recipientKind: "user",
      recipient: ids.pm2, template: "review_requested", status: "sending", attempts: 1,
      updatedAt: new Date(Date.now() - 2 * 3600_000),
    });
    const results = await runEmail(handle, [requestId], deliver);
    expect(sent.filter((m) => m.userId === ids.pm2)).toHaveLength(0);
    expect(results[0]).toMatchObject({ processed: false, sent: 0, busy: 1 });
    // The event with the stuck row is not recorded; the other email event is.
    expect((await processedOf("email", [requestId])).map((p) => p.eventId)).not.toContain(requested!.id);

    const stale = await markStaleEmailDeliveriesUnknown(handle.db);
    expect(stale.map((row) => row.eventId)).toContain(String(requested!.id));
    expect((await deliveriesOf(requestId)).find((d) => d.recipient === ids.pm2)!.status).toBe("unknown");

    await runEmail(handle, [requestId], deliver);
    expect(sent.filter((m) => m.userId === ids.pm2)).toHaveLength(0);
    expect((await processedOf("email", [requestId])).map((p) => p.eventId)).toContain(requested!.id);
  });

  it("email: preferences suppress the mail but the Inbox row still exists", async () => {
    const { requestId } = await approved();
    await handle.db
      .insert(notificationPreferences)
      .values({ id: generateId(), workspaceId: "a", userId: ids.pm2, emailApprovals: false, unsubscribeToken: generateId() })
      .onConflictDoUpdate({ target: [notificationPreferences.workspaceId, notificationPreferences.userId], set: { emailApprovals: false } });
    const { sent, deliver } = sink();
    await runEmail(handle, [requestId], deliver);
    await runInbox(handle, [requestId]);
    expect(sent.filter((m) => m.userId === ids.pm2)).toHaveLength(0);
    const row = (await deliveriesOf(requestId)).find((d) => d.recipient === ids.pm2)!;
    expect(row.status).toBe("suppressed");
    expect((await inboxOf(handle, ids.pm2, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);
    await handle.db.update(notificationPreferences).set({ emailApprovals: true }).where(eq(notificationPreferences.userId, ids.pm2));
  });
});

describe("A8b: events:replay", () => {
  const store = {
    candidates: (query: Parameters<typeof listReplayCandidates>[1]) => listReplayCandidates(handle.db, query),
    revive: (ids: readonly string[]) => reviveDeadEvents(handle.db, ids),
  };
  const EPOCH = new Date("2000-01-01T00:00:00Z");

  /** A queue that remembers what was added; `states` pretends jobs already exist. */
  function recordingQueue(states: Record<string, string> = {}) {
    const added: { jobId: string; data: Record<string, unknown> }[] = [];
    const retried: string[] = [];
    const queue: ReplayQueue = {
      getJob: async (id) =>
        states[id]
          ? { getState: async () => states[id]!, retry: async () => void retried.push(id), remove: async () => undefined }
          : undefined,
      add: async (_name, data, options) => void added.push({ jobId: options.jobId, data }),
    };
    return { queue, added, retried };
  }
  const replay = (queueName: string, processedBy: string | undefined, queue: ReplayQueue, extra: object = {}) =>
    replayEvents({ store, queue, queueName, processedBy, from: EPOCH, workspaceId: "a", log: () => undefined, ...extra });

  /** An approved request whose events the relay already marked published, before any consumer existed. */
  async function approvedRequest() {
    const w = await world();
    const requestId = await open(w, "editor", { reviewers: [{ userId: ids.pm2 }] });
    expect((await decide("pm2", requestId)).statusCode).toBe(201);
    await handle.db.update(outboxEvents).set({ status: "published", publishedAt: new Date() }).where(eq(outboxEvents.aggregateId, requestId));
    return requestId;
  }

  it("redelivers events whose job was lost; the consumer then does the work once, and a second replay finds nothing", async () => {
    const requestId = await approvedRequest();
    expect(await inboxOf(handle, ids.pm2, "review_requested").then((rows) => rows.filter((n) => n.targetId === requestId))).toHaveLength(0);
    const mine = new Set((await eventRows(handle, [requestId])).map((row) => String(row.id)));

    const first = recordingQueue();
    const summary = await replay(INBOX_QUEUE, "inbox", first.queue);
    const forThisRequest = first.added.filter((job) => mine.has(String(job.data.eventId)));
    expect(forThisRequest.length).toBeGreaterThan(0);
    expect(summary.readded).toBeGreaterThanOrEqual(forThisRequest.length);

    // The jobs carry the envelope the consumer reads; run them as the worker would.
    const { consumeInbox } = await import("@repo/events/consumers");
    for (const job of forThisRequest) await consumeInbox({ db: handle.db }, parseConsumerEvent(job.data));
    expect((await inboxOf(handle, ids.pm2, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);

    const second = recordingQueue();
    await replay(INBOX_QUEUE, "inbox", second.queue);
    expect(second.added.filter((job) => mine.has(String(job.data.eventId)))).toEqual([]);
  });

  it("retries a failed job and leaves a waiting one", async () => {
    const requestId = await approvedRequest();
    const [requested] = await eventRows(handle, [requestId], ["review.requested"]);
    const [completed] = await eventRows(handle, [requestId], ["review.completed"]);
    const f = recordingQueue({ [`evt-${requested!.id}`]: "failed", [`evt-${completed!.id}`]: "waiting" });
    const summary = await replay(EMAIL_QUEUE, "email", f.queue);
    expect(f.retried).toEqual([`evt-${requested!.id}`]);
    expect(f.added.map((job) => job.jobId)).not.toContain(`evt-${completed!.id}`);
    expect(summary.retried).toBe(1);
    expect(summary.inFlight).toBe(1);
  });

  it("--dry-run only counts; --include-dead revives dead events for the relay", async () => {
    const requestId = await approvedRequest();
    const [requested] = await eventRows(handle, [requestId], ["review.requested"]);
    await handle.db.update(outboxEvents).set({ status: "dead", lastError: "poison" }).where(eq(outboxEvents.id, requested!.id));
    const readStatus = async () => (await handle.db.select().from(outboxEvents).where(eq(outboxEvents.id, requested!.id)))[0]!;

    const withoutDead = await replay(INBOX_QUEUE, "inbox", recordingQueue().queue);
    expect(withoutDead.revived).toBe(0);
    expect((await readStatus()).status).toBe("dead");

    const dry = recordingQueue();
    const counted = await replay(INBOX_QUEUE, "inbox", dry.queue, { includeDead: true, dryRun: true });
    expect(counted).toMatchObject({ dryRun: true, revived: 1 });
    expect(dry.added).toEqual([]);
    expect((await readStatus()).status).toBe("dead");

    const applied = await replay(INBOX_QUEUE, "inbox", recordingQueue().queue, { includeDead: true });
    expect(applied.revived).toBe(1);
    expect(await readStatus()).toMatchObject({ status: "pending", attempts: 0, lastError: null });
  });

  it("skips migrated legacy rows with extra legacyId fields and unknown legacy types, without failing", async () => {
    const versionId = generateId();
    const payload = { workspaceId: "a", assetId: generateId(), versionId, originalObjectKey: "a/old.mp4", previewPrefix: `a/derived/${versionId}/` };
    await handle.db.insert(outboxEvents).values([
      {
        workspaceId: "a", type: "version.transcode_requested", aggregateType: "version", aggregateId: versionId,
        aggregateSeq: 0, payload: { ...payload, legacyId: "old-outbox-id", legacyIdempotencyKey: null },
        status: "published", publishedAt: new Date(), occurredAt: new Date("2025-06-01T00:00:00Z"),
      },
      {
        workspaceId: "a", type: "script.converted_to_project", aggregateType: "script", aggregateId: generateId(),
        aggregateSeq: 0, payload: { scriptId: "s", legacyId: "old-2", legacyIdempotencyKey: "key" },
        status: "published", publishedAt: new Date(), occurredAt: new Date("2025-06-01T00:00:00Z"),
      },
    ]);
    const f = recordingQueue();
    const summary = await replay(TRANSCODE_QUEUE, undefined, f.queue);
    expect(summary.skippedLegacy).toBeGreaterThanOrEqual(1);
    expect(summary.skippedPoison).toBe(0);
    expect(f.added.map((job) => job.jobId)).not.toContain(versionId);
  });

  it("limits to a workspace and a window", async () => {
    const requestId = await approvedRequest();
    const none = recordingQueue();
    const other = await replay(INBOX_QUEUE, "inbox", none.queue, { workspaceId: "b" });
    expect(other.considered).toBe(0);
    const future = await replay(INBOX_QUEUE, "inbox", none.queue, { from: new Date(Date.now() + 3600_000) });
    expect(future.considered).toBe(0);
    const past = await replay(INBOX_QUEUE, "inbox", none.queue, { from: EPOCH, to: new Date("2001-01-01") });
    expect(past.considered).toBe(0);
    expect(requestId).toBeDefined();
    expect(consumerEventOf).toBeDefined();
  });
});
