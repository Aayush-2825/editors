/**
 * RG1: what each review command locks and writes for a video, in order and with its
 * values: statuses, audit rows, events, task moves and earnings. The snapshot was taken
 * on the engine as it was before it learnt of subjects (STORYBOARDS-PLAN §8). It pays
 * editors: a change here is a change of behaviour, not a snapshot to update.
 */
import { markVersionReady } from "@repo/commands";
import { createRepository } from "@repo/db";
import { deliverables, editorCompensationProfiles, eq, generateId, reviewRequestReviewers, tasks, versions, workflowStatuses, workspaceMembers, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTestDatabase, handle } from "../test/fixtures.js";
import { as, decide, deliverableRow, ids, one, open, requestRow, startReviewsHarness, stopHarness, versionRow, world, type Who } from "../test/reviews-harness.js";
import { recordStatements } from "../test/statement-log.js";

const TABLES = [
  "review_requests", "review_request_reviewers", "review_decisions", "versions", "deliverables", "tasks",
  "audit_logs", "outbox_events", "editor_ledger_entries", "notifications", "workspace_members", "share_links",
];

beforeAll(async () => {
  await startReviewsHarness();
  await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
  await handle.db
    .insert(editorCompensationProfiles)
    .values({ id: "profile-record", workspaceId: "a", userId: ids.editor, rateMode: "per_deliverable", rateCents: 4200, currency: "USD" });
  await handle.db
    .insert(workflowStatuses)
    .values({ id: "status-a-delivered", workspaceId: "a", label: "delivered", systemCategory: "delivered", position: 9 });
  await analyzeTestDatabase();
}, 60_000);
afterAll(stopHarness);

type World = Awaited<ReturnType<typeof world>>;

/** A ready version of a video that pays the editor. */
async function payable(): Promise<World> {
  const w = await world();
  await handle.db.update(deliverables).set({ payableEditorId: ids.editor }).where(eq(deliverables.id, w.deliverableId));
  return w;
}

const record = (w: World, run: () => Promise<unknown>, more: Record<string, string> = {}) =>
  recordStatements({ tables: TABLES, names: { ...ids, task: w.taskId, deliverable: w.deliverableId, version: w.versionId, ...more } }, run);

/** Answers as the test says, so that a refused command never passes for a recorded one. */
async function answered(status: number, response: ReturnType<typeof as>) {
  const { statusCode, body } = await response;
  expect(statusCode, body).toBe(status);
}

const amend = async (who: Who, requestId: string, body: object) =>
  answered(200, as(who, "PATCH", `/review-requests/${requestId}/reviewers`, { expectedRowVersion: (await requestRow(requestId)).rowVersion, ...body }, null));

const seatOf = async (requestId: string, userId: string) =>
  (await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.requestId, requestId))).find((seat) => seat.userId === userId)!.id;

const approveInternally = async (w: World) => {
  const requestId = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
  await answered(201, decide("pm2", requestId));
};

describe("what a review command writes for a video", () => {
  it("request, internal", async () => {
    const w = await payable();
    expect(await record(w, () => open(w, "editor", { reviewers: [{ userId: ids.pm }] }))).toMatchSnapshot();
  });

  it("request, client, shown to the client by the same command", async () => {
    const w = await payable();
    await approveInternally(w);
    await handle.db.update(versions).set({ isClientVisible: false }).where(eq(versions.id, w.versionId));
    const { rowVersion } = await versionRow(w.versionId);
    const body = { stage: "client", reviewers: [{ userId: ids.client }], makeClientVisible: true, expectedRowVersion: rowVersion };
    expect(await record(w, () => answered(201, as("pm", "POST", `/videos/versions/${w.versionId}/review-requests`, body)))).toMatchSnapshot();
  });

  it("decide, one of two under ALL: the request stays open", async () => {
    const w = await payable();
    const request = await open(w, "pm", { rule: "all", reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    expect(await record(w, () => answered(201, decide("pm2", request)), { request })).toMatchSnapshot();
  });

  it("decide, approved inside, not final: nothing is paid", async () => {
    const w = await payable();
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    expect(await record(w, () => answered(201, decide("pm2", request)), { request })).toMatchSnapshot();
  });

  it("decide, approved by the client: the task is approved and the editor paid once", async () => {
    const w = await payable();
    await approveInternally(w);
    const request = await open(w, "pm", { stage: "client", reviewers: [{ userId: ids.client }] });
    const statements = await record(w, () => answered(201, decide("client", request)), { request });
    expect(statements.filter((entry) => Object.keys(entry as object).includes("insert into editor_ledger_entries"))).toHaveLength(1);
    expect(statements).toMatchSnapshot();
  });

  it("decide, changes requested", async () => {
    const w = await payable();
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    expect(
      await record(w, () => answered(201, decide("pm2", request, { decision: "request_changes", reason: "Too long" })), { request }),
    ).toMatchSnapshot();
  });

  it("decide, changes requested while another video of the task is in review", async () => {
    const w = await payable();
    const other = await world();
    await handle.db.update(deliverables).set({ taskId: w.taskId }).where(eq(deliverables.id, other.deliverableId));
    await open(other, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    expect(
      await record(w, () => answered(201, decide("pm2", request, { decision: "request_changes", reason: "Too long" })), { request }),
    ).toMatchSnapshot();
  });

  it("cancel", async () => {
    const w = await payable();
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const { rowVersion } = await requestRow(request);
    expect(
      await record(w, () => answered(200, as("pm", "POST", `/review-requests/${request}/cancel`, { expectedRowVersion: rowVersion }, null)), { request }),
    ).toMatchSnapshot();
  });

  it("amend, a reviewer added", async () => {
    const w = await payable();
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    expect(await record(w, () => amend("pm", request, { add: [{ userId: ids.owner }] }), { request })).toMatchSnapshot();
  });

  it("amend, the last one waited for removed: a final request completes and pays", async () => {
    const w = await payable();
    const request = await open(w, "pm", { rule: "all", isFinal: true, reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    await answered(201, decide("pm2", request));
    const seat = await seatOf(request, ids.owner);
    expect(await record(w, () => amend("pm", request, { remove: [seat] }), { request, seat })).toMatchSnapshot();
  });

  it("supersede, by a newer version that is ready", async () => {
    const w = await payable();
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    const next = generateId();
    await handle.db.insert(versions).values({
      id: next, workspaceId: "a", deliverableId: w.deliverableId, versionNumber: 2, originalKey: "a/2.mp4", uploadedBy: ids.editor, processingStatus: "processing",
    });
    const repo = createRepository(handle.db).systemScope("a", "test: the next version is ready");
    expect(
      await record(w, async () => expect(await markVersionReady(repo, { versionId: next })).toBe("ready"), { request, next }),
    ).toMatchSnapshot();
  });

  /** The reviewer loses the role that gave them the seat. */
  async function demotePm2() {
    await answered(200, as("owner", "PATCH", "/members/m-pm2/role", { role: "editor" }));
  }
  const restorePm2 = () => handle.db.update(workspaceMembers).set({ role: "project_manager" }).where(eq(workspaceMembers.id, "m-pm2"));

  /** Every request that still seats pm2 from the tests above would be judged too. */
  async function closeOthers() {
    const seats = await handle.db.select().from(reviewRequestReviewers).where(eq(reviewRequestReviewers.userId, ids.pm2));
    for (const { requestId } of seats) {
      const { status, rowVersion } = await requestRow(requestId);
      if (status === "open") await answered(200, as("pm", "POST", `/review-requests/${requestId}/cancel`, { expectedRowVersion: rowVersion }, null));
    }
  }

  it("reconcile, the only reviewer is no longer one: nobody can decide", async () => {
    await closeOthers();
    const w = await payable();
    const request = await open(w, "pm", { reviewers: [{ userId: ids.pm2 }] });
    try {
      expect(await record(w, demotePm2, { request })).toMatchSnapshot();
    } finally {
      await restorePm2();
    }
  });

  it("reconcile, the last one waited for is no longer a reviewer: a final request completes and pays", async () => {
    await closeOthers();
    const w = await payable();
    const request = await open(w, "pm", { rule: "all", isFinal: true, reviewers: [{ userId: ids.pm2 }, { userId: ids.owner }] });
    await answered(201, decide("owner", request));
    try {
      expect(await record(w, demotePm2, { request })).toMatchSnapshot();
    } finally {
      await restorePm2();
    }
  });

  it("reopen: the task of a delivered video goes back, and the video with it", async () => {
    const w = await payable();
    const request = await open(w, "pm", { isFinal: true, reviewers: [{ userId: ids.pm2 }] });
    await answered(201, decide("pm2", request));
    const { rowVersion } = await deliverableRow(w.deliverableId);
    await answered(200, as("pm", "POST", `/deliverables/${w.deliverableId}/deliver`, { expectedRowVersion: rowVersion }));
    const task = await one(handle.db.select().from(tasks).where(eq(tasks.id, w.taskId)));
    const body = { toStatusId: "status-a-in_progress", expectedRowVersion: task.rowVersion, reason: "One more cut" };
    expect(await record(w, () => answered(200, as("pm", "POST", `/tasks/${w.taskId}/transition`, body)), { request })).toMatchSnapshot();
  });
});
