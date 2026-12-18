/** The review engine against a real database: D7 at version-ready, and request completion. */
import { randomUUID } from "node:crypto";
import {
  auditLogs,
  createRepository,
  deliverables,
  eq,
  outboxEvents,
  projects,
  reviewDecisions,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { createTestDatabase, writtenByTransaction, type TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { completeRequest, evaluateRequest, lockReviewChain, markVersionReady, SYSTEM_SOURCE } from "./index.js";

let database: TestDatabase;
let repo: ScopedRepository;
const WS = randomUUID();
const ids = { pm: randomUUID(), editor: randomUUID(), project: randomUUID() };
const status = {
  backlog: randomUUID(),
  in_progress: randomUUID(),
  in_review: randomUUID(),
  changes_requested: randomUUID(),
  approved: randomUUID(),
};

beforeAll(async () => {
  database = await createTestDatabase("commands_review");
  const { db } = database.migrator;
  await db.insert(workspaces).values({ id: WS, name: "Starship", slug: "starship" });
  await db.insert(users).values([
    { id: ids.pm, name: "Priya", email: "priya@starship.test" },
    { id: ids.editor, name: "Ed", email: "ed@starship.test" },
  ]);
  const seed = createRepository(db).systemScope(WS, "test fixtures");
  await seed.insert(projects).values({ id: ids.project, name: "Spring Launch" });
  await seed.insert(workflowStatuses).values(
    Object.entries(status).map(([category, id], position) => ({
      id,
      label: category,
      systemCategory: category as keyof typeof status,
      position,
    })),
  );
  repo = createRepository(database.runtime.db).systemScope(WS, "test run");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

/** A task with one deliverable holding `count` ready versions; the newest is current. */
async function world(taskCategory: keyof typeof status, count = 1) {
  const taskId = randomUUID();
  const deliverableId = randomUUID();
  await repo.insert(tasks).values({
    id: taskId,
    projectId: ids.project,
    statusId: status[taskCategory],
    assigneeId: ids.editor,
    title: "Hero film",
  });
  await repo.insert(deliverables).values({ id: deliverableId, projectId: ids.project, taskId, name: "Hero" });
  const versionIds: string[] = [];
  for (let n = 1; n <= count; n++) {
    const id = randomUUID();
    versionIds.push(id);
    await repo.insert(versions).values({
      id,
      deliverableId,
      versionNumber: n,
      originalKey: `k/${id}`,
      uploadedBy: ids.editor,
      processingStatus: "ready",
    });
  }
  await repo
    .update(deliverables)
    .set({ currentVersionId: versionIds.at(-1)! })
    .where(eq(deliverables.id, deliverableId));
  return { taskId, deliverableId, versionIds };
}

/** An uploaded, processing version number `n`. */
async function processing(deliverableId: string, n: number) {
  const id = randomUUID();
  await repo.insert(versions).values({
    id,
    deliverableId,
    versionNumber: n,
    originalKey: `k/${id}`,
    uploadedBy: ids.editor,
    processingStatus: "processing",
  });
  return id;
}

async function open(
  w: { deliverableId: string },
  versionId: string,
  stage: "internal" | "client",
  isFinal: boolean,
  versionStatus: "in_review",
  statusBefore: "draft" | "internal_approved" = "draft",
) {
  const id = randomUUID();
  await repo.update(versions).set({ reviewStatus: versionStatus }).where(eq(versions.id, versionId));
  await repo.insert(reviewRequests).values({
    id,
    projectId: ids.project,
    deliverableId: w.deliverableId,
    versionId,
    stage,
    isFinal,
    statusBefore,
    requestedBy: ids.editor,
  });
  const seat = randomUUID();
  await repo.insert(reviewRequestReviewers).values({ id: seat, requestId: id, userId: ids.pm });
  return { id, seat };
}

const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
const versionOf = (id: string) => one(repo.select().from(versions).where(eq(versions.id, id)));
const deliverableOf = (id: string) => one(repo.select().from(deliverables).where(eq(deliverables.id, id)));
const requestOf = (id: string) => one(repo.select().from(reviewRequests).where(eq(reviewRequests.id, id)));
const taskCategory = async (taskId: string) => {
  const t = await one(repo.select().from(tasks).where(eq(tasks.id, taskId)));
  return (await one(repo.select().from(workflowStatuses).where(eq(workflowStatuses.id, t.statusId)))).systemCategory;
};

describe("markVersionReady (D7)", () => {
  it("supersedes the open request on the previous version and moves current_version_id", async () => {
    const w = await world("in_review", 1);
    const request = await open(w, w.versionIds[0]!, "internal", false, "in_review");
    const v2 = await processing(w.deliverableId, 2);

    expect(await markVersionReady(repo, { versionId: v2 })).toBe("ready");

    expect((await requestOf(request.id)).status).toBe("superseded");
    expect((await versionOf(w.versionIds[0]!)).reviewStatus).toBe("superseded");
    expect((await versionOf(v2)).processingStatus).toBe("ready");
    const deliverable = await deliverableOf(w.deliverableId);
    expect(deliverable.currentVersionId).toBe(v2);
    expect(deliverable.status).toBe("draft");
    expect(await taskCategory(w.taskId)).toBe("in_progress");
    const audit = await repo.select().from(auditLogs).where(eq(auditLogs.targetId, request.id));
    expect(audit.map((row) => row.action)).toEqual(["review_request.superseded"]);

    // §6.1: ready, the supersede, the mirror, their audit rows and events are one transaction.
    const readyAudit = await repo.select().from(auditLogs).where(eq(auditLogs.targetId, v2));
    expect(readyAudit.map((row) => row.action)).toEqual(["version.ready"]);
    const events = [
      ...(await repo.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, request.id))),
      ...(await repo.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, v2))),
    ];
    expect(events.map((event) => event.type).sort()).toEqual(["review.superseded", "version.ready"]);
    expect(events.find((event) => event.type === "version.ready")!.payload).toMatchObject({
      versionId: v2,
      supersededRequestIds: [request.id],
    });
    const db = database.runtime.db;
    const written = [
      ...(await writtenByTransaction(db, "versions", [v2, w.versionIds[0]!])),
      ...(await writtenByTransaction(db, "review_requests", [request.id])),
      ...(await writtenByTransaction(db, "deliverables", [w.deliverableId])),
      ...(await writtenByTransaction(db, "audit_logs", [...audit, ...readyAudit].map((row) => row.id))),
      ...(await writtenByTransaction(db, "outbox_events", events.map((event) => event.id))),
    ];
    expect(written).toHaveLength(8);
    expect(new Set(written).size).toBe(1);
  });

  it("keeps an approved version approved and returns an approved task to in_progress", async () => {
    const w = await world("approved", 1);
    await repo.update(versions).set({ reviewStatus: "approved" }).where(eq(versions.id, w.versionIds[0]!));
    const v2 = await processing(w.deliverableId, 2);

    await markVersionReady(repo, { versionId: v2 });

    expect((await versionOf(w.versionIds[0]!)).reviewStatus).toBe("approved");
    expect((await deliverableOf(w.deliverableId)).status).toBe("draft");
    expect(await taskCategory(w.taskId)).toBe("in_progress");
  });

  it("supersedes a version that becomes ready after a newer one", async () => {
    const w = await world("in_progress", 1);
    const v2 = await processing(w.deliverableId, 2);
    const v3 = await processing(w.deliverableId, 3);
    await markVersionReady(repo, { versionId: v3 });
    await markVersionReady(repo, { versionId: v2 });

    expect((await deliverableOf(w.deliverableId)).currentVersionId).toBe(v3);
    expect((await versionOf(v2)).reviewStatus).toBe("superseded");
    expect((await versionOf(v3)).reviewStatus).toBe("draft");
  });

  it("changes nothing when the job runs twice", async () => {
    const w = await world("in_progress", 1);
    const v2 = await processing(w.deliverableId, 2);
    await markVersionReady(repo, { versionId: v2 });
    const before = await versionOf(v2);
    expect(await markVersionReady(repo, { versionId: v2 })).toBe("skipped");
    expect((await versionOf(v2)).rowVersion).toBe(before.rowVersion);
  });
});

describe("completeRequest", () => {
  it("a final client approval approves version, deliverable and task", async () => {
    const w = await world("in_review", 1);
    const versionId = w.versionIds[0]!;
    const request = await open(w, versionId, "client", true, "in_review", "internal_approved");

    const closure = await repo.transaction(async (tx) => {
      const chain = await lockReviewChain(tx, { requestId: request.id });
      return completeRequest(tx, { ...chain, request: chain.request! }, "approved", SYSTEM_SOURCE("test"));
    });

    expect(closure.request.status).toBe("approved");
    expect(closure.version.reviewStatus).toBe("approved");
    expect(closure.deliverable.status).toBe("approved");
    expect(closure.task?.category).toBe("approved");
  });

  it("a non-final internal approval leaves the version internal_approved and the task in progress", async () => {
    const w = await world("in_review", 1);
    const request = await open(w, w.versionIds[0]!, "internal", false, "in_review");
    await repo.transaction(async (tx) => {
      const chain = await lockReviewChain(tx, { requestId: request.id });
      await completeRequest(tx, { ...chain, request: chain.request! }, "approved", SYSTEM_SOURCE("test"));
    });
    expect((await versionOf(w.versionIds[0]!)).reviewStatus).toBe("internal_approved");
    expect(await taskCategory(w.taskId)).toBe("in_progress");
  });

  it("changes requested moves the task to changes_requested, unless another request is open", async () => {
    const w = await world("in_review", 1);
    const request = await open(w, w.versionIds[0]!, "internal", false, "in_review");
    await repo.transaction(async (tx) => {
      const chain = await lockReviewChain(tx, { requestId: request.id });
      await completeRequest(tx, { ...chain, request: chain.request! }, "changes_requested", SYSTEM_SOURCE("test"));
    });
    expect(await taskCategory(w.taskId)).toBe("changes_requested");
    expect((await versionOf(w.versionIds[0]!)).reviewStatus).toBe("changes_requested");

    const two = await world("in_review", 1);
    const second = await repo.insert(deliverables).values({ id: randomUUID(), projectId: ids.project, taskId: two.taskId, name: "Reel" }).returning();
    const reelVersion = randomUUID();
    await repo.insert(versions).values({ id: reelVersion, deliverableId: second[0]!.id, versionNumber: 1, originalKey: "k/r", uploadedBy: ids.editor, processingStatus: "ready" });
    await repo.update(deliverables).set({ currentVersionId: reelVersion }).where(eq(deliverables.id, second[0]!.id));
    const a = await open(two, two.versionIds[0]!, "internal", false, "in_review");
    await open({ deliverableId: second[0]!.id }, reelVersion, "internal", false, "in_review");
    await repo.transaction(async (tx) => {
      const chain = await lockReviewChain(tx, { requestId: a.id });
      await completeRequest(tx, { ...chain, request: chain.request! }, "changes_requested", SYSTEM_SOURCE("test"));
    });
    expect(await taskCategory(two.taskId)).toBe("in_review");
  });
});

describe("evaluateRequest", () => {
  it("evaluates an ALL request over its seats and decisions", async () => {
    const w = await world("in_review", 1);
    const request = await open(w, w.versionIds[0]!, "internal", false, "in_review");
    await repo.update(reviewRequests).set({ rule: "all" }).where(eq(reviewRequests.id, request.id));
    await repo.insert(reviewDecisions).values({
      id: randomUUID(),
      requestId: request.id,
      reviewerId: request.seat,
      decision: "approve",
      decidedByKind: "member",
      decidedById: ids.pm,
    });
    const row = await requestOf(request.id);
    const { outcome } = await repo.transaction((tx) => evaluateRequest(tx, row));
    expect(outcome.outcome).toBe("approved");
  });
});
