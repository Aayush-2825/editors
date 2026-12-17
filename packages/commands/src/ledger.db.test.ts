/**
 * D6 earnings against a real database (A8): accrual inside `completeRequest`,
 * one earning per deliverable, the reasons nothing is paid, `per_task`
 * accrual, and the outbox event that carries the outcome.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  auditLogs,
  createRepository,
  deliverables,
  editorCompensationProfiles,
  editorLedgerEntries,
  eq,
  outboxEvents,
  projects,
  reviewRequestReviewers,
  reviewRequests,
  tasks,
  users,
  versions,
  workflowStatuses,
  workspaceMembers,
  workspaces,
  type ScopedRepository,
} from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { completeRequest, lockReviewChain, markVersionReady, SYSTEM_SOURCE } from "./index.js";

let database: TestDatabase;
let repo: ScopedRepository;
const WS = randomUUID();
const ids = {
  pm: randomUUID(),
  perDeliverable: randomUUID(),
  perTask: randomUUID(),
  noProfile: randomUUID(),
  zeroRate: randomUUID(),
  scriptwriter: randomUUID(),
  project: randomUUID(),
};
const status = {
  backlog: randomUUID(),
  in_progress: randomUUID(),
  in_review: randomUUID(),
  changes_requested: randomUUID(),
  approved: randomUUID(),
};

beforeAll(async () => {
  database = await createTestDatabase("commands_ledger");
  const { db } = database.migrator;
  await db.insert(workspaces).values({ id: WS, name: "Starship", slug: "starship", payoutsEnabled: true });
  const people: [string, string, "project_manager" | "editor" | "scriptwriter"][] = [
    [ids.pm, "Priya", "project_manager"],
    [ids.perDeliverable, "Ed", "editor"],
    [ids.perTask, "Tara", "editor"],
    [ids.noProfile, "Nia", "editor"],
    [ids.zeroRate, "Zed", "editor"],
    [ids.scriptwriter, "Sam", "scriptwriter"],
  ];
  await db.insert(users).values(people.map(([id, name]) => ({ id, name, email: `${name.toLowerCase()}@ledger.test` })));
  const seed = createRepository(db).systemScope(WS, "test fixtures");
  await seed.insert(workspaceMembers).values(people.map(([userId, , role]) => ({ id: randomUUID(), userId, role })));
  await seed.insert(editorCompensationProfiles).values([
    { id: randomUUID(), userId: ids.perDeliverable, rateMode: "per_deliverable", rateCents: 5000, currency: "USD" },
    { id: randomUUID(), userId: ids.perTask, rateMode: "per_task", rateCents: 3000, currency: "EUR" },
    { id: randomUUID(), userId: ids.zeroRate, rateMode: "per_deliverable", rateCents: 0, currency: "USD" },
  ]);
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

/** A task in review with one deliverable whose ready v1 has an open request (PM seated). */
async function world(options: { payee: string | null; assignee?: string | null; isFinal?: boolean }) {
  const taskId = randomUUID();
  const deliverableId = randomUUID();
  const versionId = randomUUID();
  await repo.insert(tasks).values({
    id: taskId,
    projectId: ids.project,
    statusId: status.in_review,
    assigneeId: options.assignee === undefined ? options.payee : options.assignee,
    title: "Hero film",
  });
  await repo.insert(deliverables).values({
    id: deliverableId,
    projectId: ids.project,
    taskId,
    name: "Hero",
    payableEditorId: options.payee,
  });
  await repo.insert(versions).values({
    id: versionId,
    deliverableId,
    versionNumber: 1,
    originalKey: `k/${versionId}`,
    uploadedBy: ids.perDeliverable,
    processingStatus: "ready",
    reviewStatus: "in_review",
  });
  await repo.update(deliverables).set({ currentVersionId: versionId }).where(eq(deliverables.id, deliverableId));
  const requestId = await openRequest(deliverableId, versionId, options.isFinal ?? true);
  return { taskId, deliverableId, versionId, requestId };
}

async function openRequest(deliverableId: string, versionId: string, isFinal: boolean) {
  const id = randomUUID();
  await repo.insert(reviewRequests).values({
    id,
    projectId: ids.project,
    deliverableId,
    versionId,
    stage: "internal",
    isFinal,
    statusBefore: "draft",
    requestedBy: ids.pm,
  });
  await repo.insert(reviewRequestReviewers).values({ id: randomUUID(), requestId: id, userId: ids.pm });
  return id;
}

function approve(requestId: string) {
  return repo.transaction(async (tx) => {
    const chain = await lockReviewChain(tx, { requestId });
    return completeRequest(tx, { ...chain, request: chain.request! }, "approved", { actorUserId: ids.pm });
  });
}

const ledgerFor = (column: "deliverableId" | "taskId", id: string) =>
  repo.select().from(editorLedgerEntries).where(eq(editorLedgerEntries[column], id));

const completedEvent = async (requestId: string) => {
  const rows = await repo
    .select()
    .from(outboxEvents)
    .where(and(eq(outboxEvents.type, "review.completed"), eq(outboxEvents.aggregateId, requestId)));
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

describe("per_deliverable earning on final approval", () => {
  it("pays the payable editor once, audited, with review.completed carrying the entry", async () => {
    const w = await world({ payee: ids.perDeliverable });
    const closure = await approve(w.requestId);

    const ledger = await ledgerFor("deliverableId", w.deliverableId);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      editorUserId: ids.perDeliverable,
      entryType: "earning",
      accrualMode: "per_deliverable",
      amountCents: 5000,
      currency: "USD",
      reviewRequestId: w.requestId,
      projectId: ids.project,
      taskId: w.taskId,
      createdById: ids.pm,
    });
    expect(closure.earning).toEqual({ status: "accrued", ledgerEntryId: ledger[0]!.id, payeeUserId: ids.perDeliverable });

    const event = await completedEvent(w.requestId);
    const request = await repo.select().from(reviewRequests).where(eq(reviewRequests.id, w.requestId));
    expect(event).toMatchObject({
      aggregateType: "review_request",
      aggregateSeq: request[0]!.eventSeq,
      actor: { kind: "member", id: ids.pm },
      status: "pending",
    });
    expect(event.payload).toMatchObject({ outcome: "approved", isFinal: true, cause: "decision", earning: closure.earning });

    const audit = await repo.select().from(auditLogs).where(eq(auditLogs.targetId, ledger[0]!.id));
    expect(audit.map((row) => row.action)).toEqual(["ledger.earning_accrued"]);
    expect(audit[0]!.metadata).toMatchObject({ before: null, after: { amountCents: 5000, currency: "USD" } });
  });

  it("does not pay again when a newer version of the deliverable is approved (already_paid)", async () => {
    const w = await world({ payee: ids.perDeliverable });
    await approve(w.requestId);

    const v2 = randomUUID();
    await repo.insert(versions).values({
      id: v2,
      deliverableId: w.deliverableId,
      versionNumber: 2,
      originalKey: `k/${v2}`,
      uploadedBy: ids.perDeliverable,
      processingStatus: "processing",
    });
    await markVersionReady(repo, { versionId: v2 });
    await repo.update(versions).set({ reviewStatus: "in_review" }).where(eq(versions.id, v2));
    const second = await openRequest(w.deliverableId, v2, true);
    const closure = await approve(second);

    expect(closure.earning).toEqual({ status: "already_paid", payeeUserId: ids.perDeliverable });
    expect(await ledgerFor("deliverableId", w.deliverableId)).toHaveLength(1);
  });

  it.each([
    ["no payee", () => ({ payee: null, assignee: null }), "no_payee"],
    ["a payee who is not an editor", () => ({ payee: ids.scriptwriter }), "no_payee"],
    ["a payee with no compensation profile", () => ({ payee: ids.noProfile }), "no_rate"],
    ["a payee whose rate is zero", () => ({ payee: ids.zeroRate }), "no_rate"],
    ["a payee paid per task", () => ({ payee: ids.perTask, assignee: null }), "not_per_deliverable"],
  ] as const)("pays nothing for %s and says why", async (_label, options, expected) => {
    const opts = options();
    const w = await world(opts);
    const closure = await approve(w.requestId);
    expect(closure.earning?.status).toBe(expected);
    expect(await ledgerFor("deliverableId", w.deliverableId)).toHaveLength(0);
    expect((await completedEvent(w.requestId)).payload).toMatchObject({ earning: { status: expected } });
  });

  it("pays nothing while payouts are off for the workspace", async () => {
    await database.migrator.db.update(workspaces).set({ payoutsEnabled: false }).where(eq(workspaces.id, WS));
    try {
      const w = await world({ payee: ids.perDeliverable });
      const closure = await approve(w.requestId);
      expect(closure.earning?.status).toBe("payouts_disabled");
      expect(await ledgerFor("deliverableId", w.deliverableId)).toHaveLength(0);
    } finally {
      await database.migrator.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, WS));
    }
  });

  it("a non-final approval pays nothing and records no earning outcome", async () => {
    const w = await world({ payee: ids.perDeliverable, isFinal: false });
    const closure = await approve(w.requestId);
    expect(closure.earning).toBeNull();
    expect(await ledgerFor("deliverableId", w.deliverableId)).toHaveLength(0);
    expect((await completedEvent(w.requestId)).payload).toMatchObject({ isFinal: false, earning: null });
  });

  it("rolls the earning, its audit row and the event back with the transaction", async () => {
    const w = await world({ payee: ids.perDeliverable });
    await expect(
      repo.transaction(async (tx) => {
        const chain = await lockReviewChain(tx, { requestId: w.requestId });
        await completeRequest(tx, { ...chain, request: chain.request! }, "approved", SYSTEM_SOURCE("test"));
        throw new Error("crash before commit");
      }),
    ).rejects.toThrow("crash before commit");
    expect(await ledgerFor("deliverableId", w.deliverableId)).toHaveLength(0);
    expect(await repo.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, w.requestId))).toHaveLength(0);
    expect((await repo.select().from(reviewRequests).where(eq(reviewRequests.id, w.requestId)))[0]!.status).toBe("open");
  });
});

describe("per_task earning when the system approves the task", () => {
  it("pays the assignee once, and not again when the task is approved after v2", async () => {
    // The deliverable's payee is the per-task editor, so the per-deliverable path pays nothing.
    const w = await world({ payee: ids.perTask, assignee: ids.perTask });
    const first = await approve(w.requestId);
    expect(first.task?.category).toBe("approved");
    expect(first.earning?.status).toBe("not_per_deliverable");

    const entries = await ledgerFor("taskId", w.taskId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      editorUserId: ids.perTask,
      accrualMode: "per_task",
      amountCents: 3000,
      currency: "EUR",
      deliverableId: null,
    });

    // v2 becomes ready: the task goes back to in_progress, then a new final approval approves it again.
    const v2 = randomUUID();
    await repo.insert(versions).values({
      id: v2,
      deliverableId: w.deliverableId,
      versionNumber: 2,
      originalKey: `k/${v2}`,
      uploadedBy: ids.perTask,
      processingStatus: "processing",
    });
    await markVersionReady(repo, { versionId: v2 });
    await repo.update(versions).set({ reviewStatus: "in_review" }).where(eq(versions.id, v2));
    await repo.update(tasks).set({ statusId: status.in_review }).where(eq(tasks.id, w.taskId));
    const second = await approve(await openRequest(w.deliverableId, v2, true));
    expect(second.task?.category).toBe("approved");
    expect(await ledgerFor("taskId", w.taskId)).toHaveLength(1);
  });

  it("pays nothing when the assignee is not an editor", async () => {
    const w = await world({ payee: null, assignee: ids.scriptwriter });
    const closure = await approve(w.requestId);
    expect(closure.task?.category).toBe("approved");
    expect(await ledgerFor("taskId", w.taskId)).toHaveLength(0);
  });
});
