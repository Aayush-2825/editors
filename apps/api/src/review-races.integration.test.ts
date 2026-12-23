/**
 * B3a (B3-PLAN §4): the review races, each in both orders. A row lock is held,
 * the two sides are queued on it one after the other (each seen waiting in
 * `pg_stat_activity`), and released: Postgres then grants them in that order.
 */
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import { auditLogs, eq, generateId, reviewRequestReviewers, reviewRequests, versions } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handle } from "../test/fixtures.js";
import {
  as,
  decide,
  decisionsOf,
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

async function waitingOnLocks(count: number) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await handle.pool.query(
      "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if (rows[0].n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`fewer than ${count} statements are waiting on a lock`);
}

/** Holds what `lockSql` locks, queues `first` then `second` behind it, releases, and returns both answers. */
async function inOrder<A, B>(lockSql: string, id: string, first: () => PromiseLike<A>, second: () => PromiseLike<B>): Promise<[A, B]> {
  const holder = await handle.pool.connect();
  const started: PromiseLike<unknown>[] = [];
  try {
    await holder.query("BEGIN");
    await holder.query(lockSql, [id]);
    const a = first().then((value) => value);
    started.push(a);
    await waitingOnLocks(1);
    const b = second().then((value) => value);
    started.push(b);
    await waitingOnLocks(2);
    await holder.query("COMMIT");
    return await Promise.all([a, b]);
  } finally {
    await holder.query("ROLLBACK").catch(() => undefined);
    holder.release();
    await Promise.allSettled(started);
  }
}

const DELIVERABLE = "select id from deliverables where id = $1 for update";

type Answer = { statusCode: number; json: () => unknown };
const outcome = (response: Answer) => [response.statusCode, json(response).code];
const ORDERS = [true, false] as const;

const openRequestsOf = (versionId: string) =>
  handle.db
    .select()
    .from(reviewRequests)
    .where(eq(reviewRequests.versionId, versionId))
    .then((rows) => rows.filter((row) => row.status === "open"));

describe("decide × cancel", () => {
  it.each(ORDERS)("decide first: %s", async (decideFirst) => {
    const w = await world();
    const requestId = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const { rowVersion } = await requestRow(requestId);
    const deciding = () => decide("pm2", requestId);
    const cancelling = () => as("pm", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: rowVersion });
    const [a, b] = decideFirst
      ? await inOrder(DELIVERABLE, w.deliverableId, deciding, cancelling)
      : await inOrder(DELIVERABLE, w.deliverableId, cancelling, deciding);

    if (decideFirst) {
      expect([a.statusCode, outcome(b)]).toEqual([201, [409, "STALE_RESOURCE"]]);
      expect((await requestRow(requestId)).status).toBe("approved");
      expect((await versionRow(w.versionId)).reviewStatus).toBe("internal_approved");
      expect(await decisionsOf(requestId)).toHaveLength(1);
    } else {
      expect([a.statusCode, outcome(b)]).toEqual([200, [409, "REQUEST_CLOSED"]]);
      expect((await requestRow(requestId)).status).toBe("cancelled");
      expect((await versionRow(w.versionId)).reviewStatus).toBe("draft");
      expect(await decisionsOf(requestId)).toHaveLength(0);
    }
  });

  it("decide reads the request under its own lock, not only the deliverable's", async () => {
    const w = await world();
    const requestId = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const holder = await handle.pool.connect();
    try {
      await holder.query("BEGIN");
      // A writer that holds the request row alone (every command today takes the deliverable first).
      await holder.query("update review_requests set status = 'cancelled', closed_at = now(), row_version = row_version + 1 where id = $1", [requestId]);
      const pending = decide("pm2", requestId).then((response) => response);
      await waitingOnLocks(1);
      await holder.query("COMMIT");
      expect(outcome(await pending)).toEqual([409, "REQUEST_CLOSED"]);
      expect(await decisionsOf(requestId)).toHaveLength(0);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });
});

describe("decide × amend removing that seat", () => {
  it.each(ORDERS)("decide first: %s", async (decideFirst) => {
    const w = await world();
    const requestId = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner2 }] });
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    const seat = seats.find((row) => row.userId === ids.pm2)!;
    const { rowVersion } = await requestRow(requestId);
    const deciding = () => decide("pm2", requestId);
    const amending = () => as("pm", "PATCH", `/review-requests/${requestId}/reviewers`, { remove: [seat.id], expectedRowVersion: rowVersion }, null);
    const [a, b] = decideFirst
      ? await inOrder(DELIVERABLE, w.deliverableId, deciding, amending)
      : await inOrder(DELIVERABLE, w.deliverableId, amending, deciding);

    const left = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId));
    if (decideFirst) {
      expect([a.statusCode, outcome(b)]).toEqual([201, [409, "STALE_RESOURCE"]]);
      expect(left).toHaveLength(2);
      expect(await decisionsOf(requestId)).toHaveLength(1);
    } else {
      expect([a.statusCode, outcome(b)]).toEqual([200, [403, "FORBIDDEN"]]);
      expect(left.map((row) => row.userId)).toEqual([ids.owner2]);
      expect(await decisionsOf(requestId)).toHaveLength(0);
    }
    expect((await requestRow(requestId)).status).toBe("open");
  });
});

describe("decide × a newer version becoming ready", () => {
  it.each(ORDERS)("decide first: %s", async (decideFirst) => {
    const w = await world();
    const requestId = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    const v2 = generateId();
    await handle.db.insert(versions).values({
      id: v2, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4",
      uploadedBy: ids.editor, processingStatus: "processing",
    });
    const repo = createRepository(handle.db).systemScope("a", "test: v2 ready");
    const deciding = () => decide("pm2", requestId);
    const readying = () => markVersionReady(repo, { versionId: v2 });

    if (decideFirst) {
      const [decided, ready] = await inOrder(DELIVERABLE, w.deliverableId, deciding, readying);
      expect([decided.statusCode, ready]).toEqual([201, "ready"]);
      expect((await requestRow(requestId)).status).toBe("approved");
      expect((await versionRow(w.versionId)).reviewStatus).toBe("approved");
      expect(await decisionsOf(requestId)).toHaveLength(1);
    } else {
      const [ready, decided] = await inOrder(DELIVERABLE, w.deliverableId, readying, deciding);
      expect([ready, outcome(decided)]).toEqual(["ready", [409, "REQUEST_CLOSED"]]);
      expect((await requestRow(requestId)).status).toBe("superseded");
      expect((await versionRow(w.versionId)).reviewStatus).toBe("superseded");
      expect(await decisionsOf(requestId)).toHaveLength(0);
    }
  });
});

describe("two requests on one version", () => {
  it.each(ORDERS)("the editor first: %s", async (editorFirst) => {
    const w = await world();
    const { rowVersion } = await versionRow(w.versionId);
    const ask = (who: Who) => () =>
      as(who, "POST", `/videos/versions/${w.versionId}/review-requests`, {
        stage: "internal",
        reviewers: [{ userId: ids.pm2 }],
        expectedRowVersion: rowVersion,
      });
    const [winner, loser]: Who[] = editorFirst ? ["editor", "pm"] : ["pm", "editor"];
    const [a, b] = await inOrder(DELIVERABLE, w.deliverableId, ask(winner!), ask(loser!));
    expect([a.statusCode, outcome(b)]).toEqual([201, [409, "STALE_RESOURCE"]]);
    const openOnes = await openRequestsOf(w.versionId);
    expect(openOnes.map((row) => row.requestedBy)).toEqual([ids[winner!]]);
  });
});

describe("a client request showing the version × the visibility switch turning it off", () => {
  async function setUp(visible: boolean) {
    const w = await world();
    await handle.db.update(versions).set({ reviewStatus: "internal_approved", isClientVisible: visible }).where(eq(versions.id, w.versionId));
    const { rowVersion } = await versionRow(w.versionId);
    const asking = (reviewer: Who) => () =>
      as("pm", "POST", `/videos/versions/${w.versionId}/review-requests`, {
        stage: "client",
        reviewers: [{ userId: ids[reviewer] }],
        makeClientVisible: true,
        expectedRowVersion: rowVersion,
      });
    const hiding = () => as("owner", "PATCH", `/videos/versions/${w.versionId}/visibility`, { isClientVisible: false, expectedRowVersion: rowVersion });
    return { w, asking, hiding };
  }

  const flagChanges = async (versionId: string) =>
    (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, versionId)).orderBy(auditLogs.createdAt))
      .filter((row) => row.action === "version.client_visibility_changed")
      .map((row) => row.metadata as { before: boolean; after: boolean });

  it("the request first: shown, then the hide is refused, its copy being old", async () => {
    const { w, asking, hiding } = await setUp(false);
    const [asked, hidden] = await inOrder(DELIVERABLE, w.deliverableId, asking("client"), hiding);
    expect([asked.statusCode, outcome(hidden)]).toEqual([201, [409, "STALE_RESOURCE"]]);
    expect(await flagChanges(w.versionId)).toEqual([{ before: false, after: true }]);
    expect((await versionRow(w.versionId)).isClientVisible).toBe(true);
    const open = await openRequestsOf(w.versionId);
    expect(open.map((row) => [row.stage, row.id])).toEqual([["client", json(asked).reviewRequest.id]]);
  });

  it("the switch first: hidden, then the request is refused, its copy being old", async () => {
    const { w, asking, hiding } = await setUp(true);
    const [hidden, asked] = await inOrder(DELIVERABLE, w.deliverableId, hiding, asking("client"));
    expect([hidden.statusCode, outcome(asked)]).toEqual([200, [409, "STALE_RESOURCE"]]);
    expect(await flagChanges(w.versionId)).toEqual([{ before: true, after: false }]);
    expect((await versionRow(w.versionId)).isClientVisible).toBe(false);
    expect(await openRequestsOf(w.versionId)).toEqual([]);
  });

  it.each(ORDERS)("a refused request leaves the flag to the switch (request first: %s)", async (requestFirst) => {
    const { w, asking, hiding } = await setUp(true);
    // client2 holds no grant on the project.
    const [a, b] = requestFirst
      ? await inOrder(DELIVERABLE, w.deliverableId, asking("client2"), hiding)
      : await inOrder(DELIVERABLE, w.deliverableId, hiding, asking("client2"));
    const [asked, hidden] = requestFirst ? [a, b] : [b, a];
    expect([outcome(asked), hidden.statusCode]).toEqual([requestFirst ? [422, "REVIEWER_NOT_ELIGIBLE"] : [409, "STALE_RESOURCE"], 200]);
    expect(await flagChanges(w.versionId)).toEqual([{ before: true, after: false }]);
    expect((await versionRow(w.versionId)).isClientVisible).toBe(false);
  });
});
