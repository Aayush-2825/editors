/**
 * A6: request, decide, cancel and amend over HTTP, with the ANY/ALL rule, the
 * duties of §5.5, stale copies and what a guest still cannot do before B6.
 */
import { randomUUID } from "node:crypto";
import {
  auditLogs,
  editorLedgerEntries,
  eq,
  inArray,
  reviewRequestReviewers,
  reviewRequests,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, handle } from "../test/fixtures.js";
import {
  as,
  category,
  decide,
  decisionsOf,
  deliverableRow,
  ids,
  json,
  open,
  requestRow,
  startReviewsHarness,
  stopHarness,
  versionRow,
  world,
  type Who,
} from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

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
