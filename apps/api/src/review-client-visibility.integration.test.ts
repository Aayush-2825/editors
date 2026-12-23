/**
 * B3a (Q2): a client-stage request on a hidden version reaches nobody, so it
 * needs `makeClientVisible`, which shows the version in the same transaction.
 */
import { randomUUID } from "node:crypto";
import { auditLogs, eq, reviewRequests, versions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inboxOf, runInbox } from "../test/consume.js";
import { handle } from "../test/fixtures.js";
import {
  as,
  decide,
  ids,
  json,
  startReviewsHarness,
  stopHarness,
  versionRow,
  world,
  type Who,
} from "../test/reviews-harness.js";

beforeAll(startReviewsHarness, 60_000);
afterAll(stopHarness);

/** Internally approved; hidden from the client unless `visible`. */
async function approved(visible = false) {
  const w = await world();
  await handle.db
    .update(versions)
    .set({ reviewStatus: "internal_approved", isClientVisible: visible })
    .where(eq(versions.id, w.versionId));
  return w;
}

async function ask(w: { versionId: string }, body: object = {}, who: Who = "pm", key = randomUUID()) {
  const { rowVersion } = await versionRow(w.versionId);
  return as(who, "POST", `/videos/versions/${w.versionId}/review-requests`, {
    stage: "client",
    reviewers: [{ userId: ids.client }],
    expectedRowVersion: rowVersion,
    ...body,
  }, key);
}

const visibilityAudits = (versionId: string) =>
  handle.db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.targetId, versionId))
    .then((rows) => rows.filter((row) => row.action === "version.client_visibility_changed"));

const requestsOf = (versionId: string) => handle.db.select().from(reviewRequests).where(eq(reviewRequests.versionId, versionId));

/** A refusal changes nothing: no request, no audit, the version as it was. */
async function expectUntouched(w: { versionId: string }, reviewStatus = "internal_approved") {
  expect(await versionRow(w.versionId)).toMatchObject({ isClientVisible: false, reviewStatus });
  expect(await requestsOf(w.versionId)).toHaveLength(0);
  expect(await visibilityAudits(w.versionId)).toHaveLength(0);
}

const outcome = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, json(response).code];

describe("a client request on a hidden version", () => {
  it.each([{}, { makeClientVisible: false }])("is refused without the flag (%o)", async (body) => {
    const w = await approved();
    expect(outcome(await ask(w, body))).toEqual([422, "CLIENT_VISIBILITY_REQUIRED"]);
    await expectUntouched(w);
  });

  it("shows the version with the flag, audits before and after, and the client is told and can decide", async () => {
    const w = await approved();
    expect((await as("client", "GET", `/videos/versions/${w.versionId}`)).statusCode).toBe(404);
    const response = await ask(w, { makeClientVisible: true });
    expect(response.statusCode, response.body).toBe(201);
    const requestId = json(response).reviewRequest.id as string;
    expect(await versionRow(w.versionId)).toMatchObject({ isClientVisible: true, reviewStatus: "in_review" });
    expect(json(response).version.rowVersion).toBe((await versionRow(w.versionId)).rowVersion);
    const audits = await visibilityAudits(w.versionId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: ids.pm, targetType: "version", metadata: { before: false, after: true } });

    await runInbox(handle, [requestId]);
    expect((await inboxOf(handle, ids.client, "review_requested")).filter((n) => n.targetId === requestId)).toHaveLength(1);
    expect((await as("client", "GET", `/videos/versions/${w.versionId}`)).statusCode).toBe(200);
    expect((await decide("client", requestId)).statusCode).toBe(201);
  });

  it("replays under the same key without a second audit row", async () => {
    const w = await approved();
    const { rowVersion } = await versionRow(w.versionId);
    const key = randomUUID();
    const body = { makeClientVisible: true, expectedRowVersion: rowVersion };
    expect([(await ask(w, body, "pm", key)).statusCode, (await ask(w, body, "pm", key)).statusCode]).toEqual([201, 201]);
    expect(await visibilityAudits(w.versionId)).toHaveLength(1);
  });

  it("stays hidden when the seats are refused", async () => {
    const w = await approved();
    const response = await ask(w, { makeClientVisible: true, reviewers: [{ userId: ids.client2 }] });
    expect(outcome(response)).toEqual([422, "REVIEWER_NOT_ELIGIBLE"]);
    await expectUntouched(w);
  });

  it("needs no flag, and writes no visibility audit, on a version already visible", async () => {
    for (const body of [{}, { makeClientVisible: true }]) {
      const w = await approved(true);
      const response = await ask(w, body);
      expect(response.statusCode, response.body).toBe(201);
      expect(await visibilityAudits(w.versionId)).toHaveLength(0);
    }
  });
});

describe("who and where the flag is allowed", () => {
  const internal = { stage: "internal", reviewers: [] as object[] };

  it("is refused on an internal request", async () => {
    const w = await world();
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
    const body = { ...internal, reviewers: [{ userId: ids.pm2 }] };
    expect(outcome(await ask(w, { ...body, makeClientVisible: true }))).toEqual([422, "REVIEW_OPTION_NOT_ALLOWED"]);
    await expectUntouched(w, "draft");
    // Asking for nothing is fine.
    expect((await ask(w, { ...body, makeClientVisible: false })).statusCode).toBe(201);
    expect((await versionRow(w.versionId)).isClientVisible).toBe(false);
  });

  it("is refused to an editor, who may still ask for an internal review without it", async () => {
    const w = await world();
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
    // The editor may request this review; only the flag is beyond them.
    const body = { ...internal, reviewers: [{ userId: ids.pm }], makeClientVisible: true };
    expect(outcome(await ask(w, body, "editor"))).toEqual([403, "FORBIDDEN"]);
    await expectUntouched(w, "draft");
    expect(outcome(await ask(await approved(), { makeClientVisible: true }, "editor"))).toEqual([403, "FORBIDDEN"]);
  });

  it("does not turn a wrong state into another answer", async () => {
    const w = await world();
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
    // Client stage straight from draft needs an internal approval first (D2).
    expect(outcome(await ask(w, { makeClientVisible: true }))).toEqual([409, "INVALID_TRANSITION"]);
    await handle.db.update(versions).set({ processingStatus: "processing" }).where(eq(versions.id, w.versionId));
    expect(outcome(await ask(w, { makeClientVisible: true }))).toEqual([409, "INVALID_TRANSITION"]);
    await expectUntouched(w, "draft");
  });
});

describe("hiding a version that is in a review", () => {
  const COPY = "This version is in a client review. Cancel or finish the request before hiding it.";
  const hide = async (versionId: string, who: Who = "owner") =>
    as(who, "PATCH", `/videos/versions/${versionId}/visibility`, { isClientVisible: false, expectedRowVersion: (await versionRow(versionId)).rowVersion });

  it("is refused with 409 REVIEW_OPEN while a client-stage request is open, and changes nothing", async () => {
    const w = await approved(true);
    const asked = await ask(w);
    expect(asked.statusCode, asked.body).toBe(201);
    const requestId = json(asked).reviewRequest.id as string;
    const [versionBefore, requestBefore] = [await versionRow(w.versionId), (await requestsOf(w.versionId))[0]!];

    const refused = await hide(w.versionId);
    expect(outcome(refused)).toEqual([409, "REVIEW_OPEN"]);
    expect(json(refused).message).toBe(COPY);

    expect(await versionRow(w.versionId)).toEqual(versionBefore);
    const requestAfter = (await requestsOf(w.versionId))[0]!;
    expect(requestAfter).toEqual(requestBefore);
    expect([requestAfter.id, requestAfter.status]).toEqual([requestId, "open"]);
    expect(await visibilityAudits(w.versionId)).toHaveLength(0);
  });

  it("is refused for a PM as well", async () => {
    const w = await approved(true);
    expect((await ask(w)).statusCode).toBe(201);
    expect(outcome(await hide(w.versionId, "pm"))).toEqual([409, "REVIEW_OPEN"]);
  });

  it("is allowed with an internal-stage request open: no client can see it", async () => {
    const w = await world();
    const { rowVersion } = await versionRow(w.versionId);
    const asked = await as("pm", "POST", `/videos/versions/${w.versionId}/review-requests`, {
      stage: "internal",
      reviewers: [{ userId: ids.pm2 }],
      expectedRowVersion: rowVersion,
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const hidden = await hide(w.versionId);
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect((await versionRow(w.versionId)).isClientVisible).toBe(false);
    expect((await requestsOf(w.versionId)).map((row) => row.status)).toEqual(["open"]);
    expect((await visibilityAudits(w.versionId)).map((row) => row.metadata)).toEqual([{ before: true, after: false }]);
  });

  it("is allowed once the client request is cancelled or decided", async () => {
    const w = await approved(true);
    const asked = await ask(w);
    const requestId = json(asked).reviewRequest.id as string;
    expect(outcome(await hide(w.versionId))).toEqual([409, "REVIEW_OPEN"]);
    expect((await decide("client", requestId)).statusCode).toBe(201);
    const hidden = await hide(w.versionId);
    expect(hidden.statusCode, hidden.body).toBe(200);
    expect((await versionRow(w.versionId)).isClientVisible).toBe(false);
  });

  it("does not stop showing the version or the download switch", async () => {
    const w = await approved(true);
    expect((await ask(w)).statusCode).toBe(201);
    const { rowVersion } = await versionRow(w.versionId);
    const shown = await as("owner", "PATCH", `/videos/versions/${w.versionId}/visibility`, { isClientVisible: true, expectedRowVersion: rowVersion });
    expect(shown.statusCode, shown.body).toBe(200);
    const download = await as("owner", "PATCH", `/videos/versions/${w.versionId}/download-access`, { clientDownloadEnabled: true, expectedRowVersion: rowVersion });
    expect(download.statusCode, download.body).toBe(200);
  });
});
