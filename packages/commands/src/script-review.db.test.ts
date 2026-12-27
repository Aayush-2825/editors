/** The review engine with a script's published version as the subject (STORYBOARDS-PLAN §3, §5.1; RG2). */
import { randomUUID } from "node:crypto";
import {
  auditLogs, createRepository, editorLedgerEntries, eq, outboxEvents, projects, reviewRequestReviewers, reviewRequests, scripts, scriptVersions, tasks, users, workflowStatuses, workspaces,
  type ScopedRepository,
} from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeRequestUndecided, completeRequest, lockReviewChain, lockSubject, replaceScriptVersions, ReviewNotFoundError, SYSTEM_SOURCE, type ReviewChain, type RequestRow,
} from "./index.js";

let database: TestDatabase;
let repo: ScopedRepository;
const WS = randomUUID();
const ids = { pm: randomUUID(), writer: randomUUID(), project: randomUUID(), status: randomUUID(), task: randomUUID() };

beforeAll(async () => {
  database = await createTestDatabase("commands_script_review");
  const { db } = database.migrator;
  await db.insert(workspaces).values({ id: WS, name: "Starship", slug: "starship" });
  await db.insert(users).values([
    { id: ids.pm, name: "Priya", email: "priya@starship.test" },
    { id: ids.writer, name: "Wren", email: "wren@starship.test" },
  ]);
  const seed = createRepository(db).systemScope(WS, "test fixtures");
  await seed.insert(projects).values({ id: ids.project, name: "Spring Launch" });
  await seed.insert(workflowStatuses).values({ id: ids.status, label: "In review", systemCategory: "in_review", position: 0 });
  await seed.insert(tasks).values({ id: ids.task, projectId: ids.project, statusId: ids.status, assigneeId: ids.writer, title: "Write it" });
  repo = createRepository(database.runtime.db).systemScope(WS, "test run");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

type Script = typeof scripts.$inferInsert;
type Version = typeof scriptVersions.$inferInsert;
const SOURCE = SYSTEM_SOURCE("test");

async function script(set: Partial<Script> = {}) {
  const id = randomUUID();
  await repo.insert(scripts).values({ id, projectId: ids.project, title: "Opening", createdByUserId: ids.writer, ...set } as Script);
  return id;
}

async function version(scriptId: string, versionNumber: number, set: Partial<Version> = {}) {
  const id = randomUUID();
  await repo.insert(scriptVersions).values({ id, scriptId, versionNumber, title: "Opening", label: `v${versionNumber}`, content: [], createdByUserId: ids.writer, ...set } as Version);
  return id;
}

/** A version under an open request. */
async function underReview(set: Partial<typeof reviewRequests.$inferInsert> = {}, of: Partial<Script> = {}) {
  const scriptId = await script({ approvalStatus: "in_review", ...of });
  const versionId = await version(scriptId, 1, { reviewStatus: "in_review" });
  const requestId = randomUUID();
  await repo.insert(reviewRequests).values({
    id: requestId, projectId: ids.project, subjectKind: "script_version", scriptId, scriptVersionId: versionId, stage: "internal", statusBefore: "draft", requestedBy: ids.pm, ...set,
  } as typeof reviewRequests.$inferInsert);
  await repo.insert(reviewRequestReviewers).values({ id: randomUUID(), requestId, userId: ids.pm });
  return { scriptId, versionId, requestId };
}

const one = async <T>(rows: Promise<T[]>) => (await rows)[0]!;
const scriptOf = (id: string) => one(repo.select().from(scripts).where(eq(scripts.id, id)));
const versionOf = (id: string) => one(repo.select().from(scriptVersions).where(eq(scriptVersions.id, id)));
const requestOf = (id: string) => one(repo.select().from(reviewRequests).where(eq(reviewRequests.id, id)));
const eventsOf = (id: string) => repo.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, id));
const open = (chain: ReviewChain) => ({ ...chain, request: chain.request as RequestRow });

describe("the chain of a script's request", () => {
  it("is found by the request and by the version, and is not a video's", async () => {
    const w = await underReview();
    await repo.transaction(async (tx) => {
      const byRequest = await lockSubject(tx, { requestId: w.requestId });
      expect(byRequest).toMatchObject({ kind: "script_version", script: { id: w.scriptId }, version: { id: w.versionId }, request: { id: w.requestId }, task: null });
      const byVersion = await lockSubject(tx, { kind: "script_version", versionId: w.versionId });
      expect(byVersion.request?.id).toBe(w.requestId);
      await expect(lockReviewChain(tx, { requestId: w.requestId })).rejects.toBeInstanceOf(ReviewNotFoundError);
      await expect(lockSubject(tx, { kind: "version", versionId: w.versionId })).rejects.toBeInstanceOf(ReviewNotFoundError);
    });
  });

  it("is gone with its script, and with its project", async () => {
    const w = await underReview();
    await repo.update(scripts).set({ deletedAt: new Date() }).where(eq(scripts.id, w.scriptId));
    await expect(repo.transaction((tx) => lockSubject(tx, { requestId: w.requestId }))).rejects.toBeInstanceOf(ReviewNotFoundError);
    await repo.update(scripts).set({ deletedAt: null }).where(eq(scripts.id, w.scriptId));
    await repo.update(projects).set({ deletedAt: new Date(), purgeAfter: new Date() }).where(eq(projects.id, ids.project));
    try {
      await expect(repo.transaction((tx) => lockSubject(tx, { requestId: w.requestId }))).rejects.toBeInstanceOf(ReviewNotFoundError);
    } finally {
      await repo.update(projects).set({ deletedAt: null, purgeAfter: null }).where(eq(projects.id, ids.project));
    }
  });
});

describe("a script's request completes", () => {
  it.each([
    { stage: "client", isFinal: true, outcome: "approved", version: "approved", mirror: "approved", from: "drafted", production: "approved" },
    { stage: "client", isFinal: true, outcome: "approved", version: "approved", mirror: "approved", from: "idea", production: "approved" },
    { stage: "client", isFinal: true, outcome: "approved", version: "approved", mirror: "approved", from: "shot", production: "shot" },
    { stage: "internal", isFinal: true, outcome: "approved", version: "approved", mirror: "approved", from: "drafted", production: "approved" },
    { stage: "internal", isFinal: false, outcome: "approved", version: "internal_approved", mirror: "in_review", from: "drafted", production: "drafted" },
    { stage: "internal", isFinal: true, outcome: "changes_requested", version: "changes_requested", mirror: "draft", from: "drafted", production: "drafted" },
    { stage: "client", isFinal: true, outcome: "changes_requested", version: "changes_requested", mirror: "draft", from: "drafted", production: "drafted" },
  ] as const)("$stage, final $isFinal, $outcome, from $from", async (row) => {
    const w = await underReview({ stage: row.stage, isFinal: row.isFinal }, { productionStatus: row.from });
    const ledger = (await repo.select().from(editorLedgerEntries)).length;
    const task = await one(repo.select().from(tasks).where(eq(tasks.id, ids.task)));

    const closure = await repo.transaction(async (tx) => completeRequest(tx, open(await lockSubject(tx, { requestId: w.requestId })), row.outcome, SOURCE));

    expect((await requestOf(w.requestId)).status).toBe(row.outcome);
    expect((await versionOf(w.versionId)).reviewStatus).toBe(row.version);
    expect(await scriptOf(w.scriptId)).toMatchObject({ approvalStatus: row.mirror, productionStatus: row.production });
    // D6: a script pays nobody and moves no task, whatever was decided.
    expect(closure).toMatchObject({ earning: null, task: null });
    expect(await repo.select().from(editorLedgerEntries)).toHaveLength(ledger);
    expect(await one(repo.select().from(tasks).where(eq(tasks.id, ids.task)))).toEqual(task);

    const [event] = await eventsOf(w.requestId);
    expect(event).toMatchObject({
      type: "review.completed",
      payload: {
        requestId: w.requestId, projectId: ids.project, deliverableId: null, versionId: null, taskId: null, earning: null,
        subject: { kind: "script_version", containerId: w.scriptId, versionId: w.versionId },
      },
    });
    const [audit] = await repo.select().from(auditLogs).where(eq(auditLogs.targetId, w.requestId));
    expect(audit?.metadata).toMatchObject({ versionId: w.versionId, script: { from: "in_review", to: row.mirror } });
    expect(audit?.metadata).not.toHaveProperty("deliverable");
  });

  it("goes back to what it was when the request is cancelled", async () => {
    const w = await underReview();
    await repo.transaction(async (tx) =>
      closeRequestUndecided(tx, open(await lockSubject(tx, { requestId: w.requestId })), "cancel", { kind: "user", userId: ids.pm, classes: ["owner"] } as never, SOURCE),
    );
    expect((await versionOf(w.versionId)).reviewStatus).toBe("draft");
    expect((await scriptOf(w.scriptId)).approvalStatus).toBe("draft");
  });
});

describe("a newer version of a script", () => {
  it("supersedes the open request and every older published version that is not at its end", async () => {
    const w = await underReview();
    const approved = await version(w.scriptId, 2, { reviewStatus: "approved" });
    const snapshot = await version(w.scriptId, 3, { reason: "restore" });
    const next = await version(w.scriptId, 4);

    const superseded = await repo.transaction((tx) => replaceScriptVersions(tx, { id: next, scriptId: w.scriptId }, SOURCE));

    expect(superseded).toEqual([w.requestId]);
    expect((await requestOf(w.requestId)).status).toBe("superseded");
    expect((await versionOf(w.versionId)).reviewStatus).toBe("superseded");
    expect((await versionOf(approved)).reviewStatus).toBe("approved");
    expect((await versionOf(snapshot)).reviewStatus).toBe("draft");
    expect((await versionOf(next)).reviewStatus).toBe("draft");
    expect((await eventsOf(w.requestId))[0]).toMatchObject({ type: "review.superseded", payload: { byVersionId: next, subject: { versionId: w.versionId } } });
  });

  it("puts an approved script back to drafted, and leaves one that is shot", async () => {
    for (const [before, after] of [["approved", "drafted"], ["shot", "shot"], ["idea", "idea"]] as const) {
      const scriptId = await script({ approvalStatus: "approved", productionStatus: before });
      await version(scriptId, 1, { reviewStatus: "approved" });
      const next = await version(scriptId, 2);
      await repo.transaction((tx) => replaceScriptVersions(tx, { id: next, scriptId }, SOURCE));
      expect(await scriptOf(scriptId)).toMatchObject({ approvalStatus: "draft", productionStatus: after });
    }
  });
});
