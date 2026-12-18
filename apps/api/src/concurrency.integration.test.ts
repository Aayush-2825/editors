import {
  and,
  auditLogs,
  editorCompensationProfiles,
  editorLedgerEntries,
  eq,
  payoutRequests,
  projectMemberAssignments,
  shareLinks,
  tasks,
  users,
  workflowStatuses,
  workspaceInvoices,
  outboxEvents,
  workspaceMembers,
  workspaces,
  writtenByTransaction,
} from "@repo/db/testing";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  analyzeTestDatabase,
  app,
  asOwnerA,
  handle,
  PASSWORD,
  startHarness,
  stopHarness,
} from "../test/fixtures.js";

/**
 * A3.2: the four state commands under §6.6 optimistic locking, the 409
 * contracts (F9), D6 (no earning on a task move), D13 (sole-owner
 * self-settlement), the §5.7 read-only allowlist and the stepped billing lock.
 * Runs on the harness's throwaway database, in workspace A.
 */
beforeAll(async () => {
  await startHarness();
  await seedWorkspaceA();
  await analyzeTestDatabase();
}, 60_000);
afterAll(stopHarness);

const STATUS = {
  backlog: "status-a",
  inProgress: "c-in-progress",
  inReview: "c-in-review",
  approved: "c-approved",
  approvedAlt: "c-approved-alt",
  delivered: "c-delivered",
  archived: "c-archived",
} as const;

let ownerAId = "";
let editorId = "";
let editorCookie = "";
let platformCookie = "";

async function signUpAndIn(name: string, email: string): Promise<{ id: string; cookie: string }> {
  const signUp = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    headers: { origin: "http://localhost:3000" },
    payload: { name, email, password: PASSWORD },
  });
  expect(signUp.statusCode, signUp.body).toBe(200);
  const id = (signUp.json() as { user: { id: string } }).user.id;
  await handle.db.update(users).set({ emailVerified: true }).where(eq(users.id, id));
  const signIn = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: "http://localhost:3000" },
    payload: { email, password: PASSWORD },
  });
  expect(signIn.statusCode, signIn.body).toBe(200);
  const cookie = [signIn.headers["set-cookie"] ?? []]
    .flat()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  return { id, cookie };
}

async function seedWorkspaceA() {
  const [owner] = await handle.db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, "member-a"));
  ownerAId = owner!.userId;

  await handle.db.insert(workflowStatuses).values([
    { id: STATUS.inProgress, workspaceId: "a", label: "Editing", systemCategory: "in_progress", position: 1 },
    { id: STATUS.inReview, workspaceId: "a", label: "In review", systemCategory: "in_review", position: 2 },
    { id: STATUS.approved, workspaceId: "a", label: "Approved", systemCategory: "approved", position: 3 },
    { id: STATUS.approvedAlt, workspaceId: "a", label: "Approved: ready to export", systemCategory: "approved", position: 4 },
    { id: STATUS.delivered, workspaceId: "a", label: "Delivered", systemCategory: "delivered", position: 5 },
    { id: STATUS.archived, workspaceId: "a", label: "Archived", systemCategory: "archived", position: 6 },
  ]);

  const editor = await signUpAndIn("Eli Editor", "eli@starship.test");
  editorId = editor.id;
  editorCookie = editor.cookie;
  await handle.db
    .insert(workspaceMembers)
    .values({ id: "member-a-editor", workspaceId: "a", userId: editorId, role: "editor" });

  const platform = await signUpAndIn("Pat Platform", "ops@platform.test");
  platformCookie = platform.cookie;
  await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.id, platform.id));
}

let taskSeq = 0;
async function makeTask(statusId: string, assigneeId: string | null = editorId) {
  const id = `c-task-${++taskSeq}`;
  await handle.db.insert(tasks).values({
    id,
    workspaceId: "a",
    projectId: "project-a",
    statusId,
    assigneeId,
    title: `Concurrency ${taskSeq}`,
  });
  return id;
}

function asEditorA(method: InjectOptions["method"], url: string, payload?: object) {
  return app.inject({
    method,
    url: `/api/v1/workspace${url}`,
    headers: { cookie: editorCookie, "x-workspace-slug": "studio-a" },
    ...(payload ? { payload } : {}),
  });
}

function asPlatform(workspaceId: string, payload: object) {
  return app.inject({
    method: "PATCH",
    url: `/api/v1/platform/workspaces/${workspaceId}/status`,
    headers: { cookie: platformCookie },
    payload,
  });
}

async function webhook(eventType: string, invoiceId: string) {
  const [invoice] = await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, invoiceId));
  const payload = {
    eventId: `evt-${eventType}-${Date.now()}-${Math.random()}`,
    eventType,
    workspaceId: "a",
    invoiceId,
    amountCents: invoice!.amountCents,
    currency: invoice!.currency,
  };
  const secret = process.env.BILLING_WEBHOOK_SECRET;
  const headers = secret
    ? { "x-billing-signature": createHmac("sha256", secret).update(JSON.stringify(payload)).digest("hex") }
    : {};
  return app.inject({ method: "POST", url: "/api/v1/webhooks/billing/stripe", headers, payload });
}

async function workspaceA() {
  const [row] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
  return row!;
}

async function setWorkspaceStatus(status: "active" | "past_due" | "read_only") {
  await handle.db.update(workspaces).set({ status }).where(eq(workspaces.id, "a"));
}

/** Exactly one of two racing requests wins; the loser is 409 STALE_RESOURCE. */
function expectOneWinner(responses: LightMyRequestResponse[], winnerStatus = 200) {
  const codes = responses.map((r) => r.statusCode).sort();
  expect(codes, responses.map((r) => r.body).join("\n")).toEqual([winnerStatus, 409].sort());
  const loser = responses.find((r) => r.statusCode === 409)!;
  return loser.json() as {
    code: string;
    expectedRowVersion: number;
    current: { rowVersion: number } | null;
  };
}

beforeEach(async () => {
  await setWorkspaceStatus("active");
});

describe("§6.6 concurrent commands: exactly one wins", () => {
  it("tasks.transition", async () => {
    const taskId = await makeTask(STATUS.backlog);
    const loser = expectOneWinner(
      await Promise.all([
        asOwnerA("POST", `/tasks/${taskId}/move`, { statusId: STATUS.inProgress, expectedRowVersion: 0 }),
        asOwnerA("POST", `/tasks/${taskId}/move`, { statusId: STATUS.archived, expectedRowVersion: 0 }),
      ]),
    );
    expect(loser).toMatchObject({ code: "STALE_RESOURCE", expectedRowVersion: 0, current: { rowVersion: 1 } });
  });

  it("payouts.review", async () => {
    await handle.db.insert(payoutRequests).values({
      id: "c-payout-race",
      workspaceId: "a",
      editorUserId: editorId,
      amountCents: 100,
      payoutMethod: "bank_transfer",
      payoutDetails: "Eli account",
    });
    const loser = expectOneWinner(
      await Promise.all([
        asOwnerA("PATCH", "/payouts/requests/c-payout-race", { status: "approved", expectedRowVersion: 0 }),
        asOwnerA("PATCH", "/payouts/requests/c-payout-race", { status: "rejected", expectedRowVersion: 0 }),
      ]),
    );
    expect(loser).toMatchObject({ code: "STALE_RESOURCE", current: { rowVersion: 1 } });
  });

  it("shareLinks.revoke, and the stale body never shows the token hash", async () => {
    await handle.db.insert(shareLinks).values({
      id: "c-link-race",
      workspaceId: "a",
      tokenHash: createHash("sha256").update("c-link-race").digest("hex"),
      scopeType: "deliverable",
      mode: "review",
      deliverableId: "asset-a",
    });
    const responses = await Promise.all([
      asOwnerA("DELETE", "/share-links/c-link-race", { expectedRowVersion: 0 }),
      asOwnerA("DELETE", "/share-links/c-link-race", { expectedRowVersion: 0 }),
    ]);
    const loser = expectOneWinner(responses);
    expect(loser).toMatchObject({ code: "STALE_RESOURCE", current: { rowVersion: 1, status: "revoked" } });
    expect(JSON.stringify(loser)).not.toContain("tokenHash");
    // §6.1: the revoke, its audit row and share_link.revoked commit together, once.
    const audit = await handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, "c-link-race"), eq(auditLogs.action, "share_link.revoked")));
    const events = await handle.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, "c-link-race"));
    expect([audit.length, events.map((e) => e.type)]).toEqual([1, ["share_link.revoked"]]);
    const written = [
      ...(await writtenByTransaction(handle.db, "share_links", ["c-link-race"])),
      ...(await writtenByTransaction(handle.db, "audit_logs", [audit[0]!.id])),
      ...(await writtenByTransaction(handle.db, "outbox_events", [events[0]!.id])),
    ];
    expect(new Set(written).size).toBe(1);
  });

  it("workspaces.setBillingStatus", async () => {
    const { rowVersion } = await workspaceA();
    const loser = expectOneWinner(
      await Promise.all([
        asPlatform("a", { status: "suspended", expectedRowVersion: rowVersion, reason: "Abuse report" }),
        asPlatform("a", { status: "read_only", expectedRowVersion: rowVersion, reason: "Chargeback" }),
      ]),
    );
    expect(loser).toMatchObject({ code: "STALE_RESOURCE", current: { rowVersion: rowVersion + 1 } });
  });
});

describe("409 contracts for task moves (F9)", () => {
  it("a stale version alone is STALE_RESOURCE with the current task", async () => {
    const taskId = await makeTask(STATUS.backlog);
    const response = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.inProgress,
      expectedRowVersion: 7,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "STALE_RESOURCE",
      resource: "task",
      id: taskId,
      expectedRowVersion: 7,
      current: { id: taskId, statusId: STATUS.backlog, rowVersion: 0 },
    });
  });

  it("moving to in_review is SYSTEM_TRANSITION with the request_review flow", async () => {
    const taskId = await makeTask(STATUS.inProgress);
    const response = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.inReview,
      expectedRowVersion: 0,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "SYSTEM_TRANSITION",
      machine: "task",
      from: "in_progress",
      to: "in_review",
      command: "open_review",
      flow: "request_review",
    });
  });

  it("in_progress -> backlog is INVALID_TRANSITION with the allowed commands", async () => {
    const taskId = await makeTask(STATUS.inProgress);
    const response = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.backlog,
      expectedRowVersion: 0,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "INVALID_TRANSITION",
      from: "in_progress",
      to: "backlog",
      command: "move",
      allowed: ["archive"],
    });
  });

  it("an editor who is not the assignee cannot start the task", async () => {
    const taskId = await makeTask(STATUS.backlog, ownerAId);
    // On the project, so the task is visible; off it the answer is 404.
    await handle.db
      .insert(projectMemberAssignments)
      .values({ id: "c-on-project", workspaceId: "a", projectId: "project-a", memberId: "member-a-editor" });
    const response = await asEditorA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.inProgress,
      expectedRowVersion: 0,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "INVALID_TRANSITION",
      command: "start",
      reason: "actor_not_allowed",
    });
  });

  it("the assignee starts their own task, and the version is bumped and audited", async () => {
    const taskId = await makeTask(STATUS.backlog);
    const response = await asEditorA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.inProgress,
      expectedRowVersion: 0,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ task: { statusId: STATUS.inProgress, rowVersion: 1 } });
    const audits = await handle.db
      .select({ action: auditLogs.action, metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(eq(auditLogs.targetId, taskId));
    expect(audits).toEqual([
      expect.objectContaining({ action: "task.moved", metadata: expect.objectContaining({ command: "start" }) }),
    ]);
  });

  it("a reorder inside the same column is not versioned", async () => {
    const taskId = await makeTask(STATUS.inProgress);
    const response = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.inProgress,
      position: 4,
      expectedRowVersion: 99,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ task: { position: expect.any(String), rowVersion: 0 } });
    expect((response.json() as { task: { position: string } }).task.position).not.toBe("a0");
  });

  it("PATCH with statusId needs expectedRowVersion and goes through the task machine", async () => {
    const taskId = await makeTask(STATUS.inProgress);
    const missing = await asOwnerA("PATCH", `/tasks/${taskId}`, { statusId: STATUS.approved });
    expect(missing.statusCode).toBe(400);
    const systemOnly = await asOwnerA("PATCH", `/tasks/${taskId}`, {
      statusId: STATUS.approved,
      expectedRowVersion: 0,
    });
    expect(systemOnly.statusCode).toBe(409);
    expect(systemOnly.json()).toMatchObject({ code: "SYSTEM_TRANSITION" });
    const renamed = await asOwnerA("PATCH", `/tasks/${taskId}`, { title: "Renamed" });
    expect(renamed.json()).toMatchObject({ task: { title: "Renamed", rowVersion: 0 } });
  });
});

describe("same-category moves in manager-only categories", () => {
  it("an editor cannot move a task between two custom approved columns; a manager can", async () => {
    const taskId = await makeTask(STATUS.approved);
    const editorMove = await asEditorA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.approvedAlt,
      expectedRowVersion: 0,
    });
    expect(editorMove.statusCode).toBe(409);
    expect(editorMove.json()).toMatchObject({
      code: "INVALID_TRANSITION",
      from: "approved",
      to: "approved",
      command: "move",
      reason: "actor_not_allowed",
    });
    const [unchanged] = await handle.db.select().from(tasks).where(eq(tasks.id, taskId));
    expect(unchanged).toMatchObject({ statusId: STATUS.approved, rowVersion: 0 });

    const ownerMove = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.approvedAlt,
      expectedRowVersion: 0,
    });
    expect(ownerMove.statusCode, ownerMove.body).toBe(200);
    expect(ownerMove.json()).toMatchObject({ task: { statusId: STATUS.approvedAlt, rowVersion: 1 } });
  });
});

describe("D6: task moves never create earnings", () => {
  it("dragging to approved is refused and writes no ledger row", async () => {
    await handle.db.update(workspaces).set({ payoutsEnabled: true }).where(eq(workspaces.id, "a"));
    await handle.db
      .insert(editorCompensationProfiles)
      .values({ id: "c-profile-editor", workspaceId: "a", userId: editorId, rateCents: 5000 });
    const taskId = await makeTask(STATUS.inProgress);

    const response = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.approved,
      expectedRowVersion: 0,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "SYSTEM_TRANSITION" });

    const earnings = await handle.db
      .select()
      .from(editorLedgerEntries)
      .where(eq(editorLedgerEntries.taskId, taskId));
    expect(earnings).toHaveLength(0);
  });
});

describe("D13: settling an owner's own payout request", () => {
  it("the sole owner settles their own request and it is recorded as self_settled", async () => {
    await handle.db.insert(payoutRequests).values({
      id: "c-payout-self",
      workspaceId: "a",
      editorUserId: ownerAId,
      amountCents: 100,
      payoutMethod: "bank_transfer",
      payoutDetails: "Maya account",
    });
    const response = await asOwnerA("PATCH", "/payouts/requests/c-payout-self", {
      status: "approved",
      expectedRowVersion: 0,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      request: { status: "approved", selfSettled: true, rowVersion: 1 },
    });
    const [audit] = await handle.db
      .select({ metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, "c-payout-self"), eq(auditLogs.action, "payout.request_approved")));
    expect(audit?.metadata).toMatchObject({ selfSettled: true });
  });

  it("with a second owner, the requester cannot settle their own request", async () => {
    await handle.db.insert(payoutRequests).values({
      id: "c-payout-other-owner",
      workspaceId: "a",
      editorUserId: ownerAId,
      amountCents: 100,
      payoutMethod: "bank_transfer",
      payoutDetails: "Maya account",
    });
    await handle.db
      .update(workspaceMembers)
      .set({ role: "agency_owner" })
      .where(eq(workspaceMembers.id, "member-a-editor"));
    try {
      const response = await asOwnerA("PATCH", "/payouts/requests/c-payout-other-owner", {
        status: "approved",
        expectedRowVersion: 0,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "FORBIDDEN", reason: "separation_of_duties" });
    } finally {
      await handle.db
        .update(workspaceMembers)
        .set({ role: "editor" })
        .where(eq(workspaceMembers.id, "member-a-editor"));
    }
  });

  it("mark_paid from pending is refused", async () => {
    await handle.db.insert(payoutRequests).values({
      id: "c-payout-pending",
      workspaceId: "a",
      editorUserId: editorId,
      amountCents: 100,
      payoutMethod: "bank_transfer",
      payoutDetails: "Eli account",
    });
    const response = await asOwnerA("PATCH", "/payouts/requests/c-payout-pending", {
      status: "paid",
      expectedRowVersion: 0,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "INVALID_TRANSITION", from: "pending", to: "paid" });
  });
});

describe("§5.7 read-only allowlist", () => {
  it("a read_only workspace can revoke a share link but cannot move a task", async () => {
    await handle.db.insert(shareLinks).values({
      id: "c-link-ro",
      workspaceId: "a",
      tokenHash: createHash("sha256").update("c-link-ro").digest("hex"),
      scopeType: "deliverable",
      mode: "review",
      deliverableId: "asset-a",
    });
    const taskId = await makeTask(STATUS.backlog);
    await setWorkspaceStatus("read_only");

    const revoke = await asOwnerA("DELETE", "/share-links/c-link-ro", { expectedRowVersion: 0 });
    expect(revoke.statusCode, revoke.body).toBe(200);
    expect(revoke.json()).toMatchObject({ revoked: true, shareLink: { status: "revoked", rowVersion: 1 } });

    const move = await asOwnerA("POST", `/tasks/${taskId}/move`, {
      statusId: STATUS.inProgress,
      expectedRowVersion: 0,
    });
    expect(move.statusCode).toBe(403);
    expect(move.json()).toMatchObject({ code: "FORBIDDEN", reason: "read_only" });
  });

  it("a past_due workspace stays writable", async () => {
    await setWorkspaceStatus("past_due");
    const created = await asOwnerA("POST", "/tasks", { projectId: "project-a", title: "Past due cut" });
    expect(created.statusCode, created.body).toBe(201);
  });

  it("revoking an already revoked link is INVALID_TRANSITION", async () => {
    const [link] = await handle.db.select().from(shareLinks).where(eq(shareLinks.id, "c-link-ro"));
    const response = await asOwnerA("DELETE", "/share-links/c-link-ro", {
      expectedRowVersion: link!.rowVersion,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "INVALID_TRANSITION", from: "revoked", command: "revoke" });
  });
});

describe("billing moves", () => {
  it("payment_failed marks past_due, paid restores active", async () => {
    const before = await workspaceA();
    const failed = await webhook("invoice.payment_failed", "invoice-a");
    expect(failed.statusCode, failed.body).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "past_due", rowVersion: before.rowVersion + 1 });

    const paid = await webhook("invoice.paid", "invoice-a");
    expect(paid.statusCode, paid.body).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "active", rowVersion: before.rowVersion + 2 });
  });

  it("the grace check locks in two audited steps, active -> past_due -> read_only", async () => {
    const before = await workspaceA();
    await handle.db.insert(workspaceInvoices).values({
      id: "c-invoice-overdue",
      workspaceId: "a",
      amountCents: 9900,
      status: "open",
      dueAt: new Date(Date.now() - 8 * 86_400_000),
    });
    const grace = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces/a/billing/run-grace-check",
      headers: { cookie: platformCookie },
    });
    expect(grace.statusCode, grace.body).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "read_only", rowVersion: before.rowVersion + 2 });

    const audits = await handle.db
      .select({ metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, "a"), eq(auditLogs.action, "workspace.grace_read_only")));
    expect(audits.map((a) => (a.metadata as { command: string }).command).sort()).toEqual([
      "lock",
      "mark_past_due",
    ]);

    const paid = await webhook("invoice.paid", "c-invoice-overdue");
    expect(paid.statusCode, paid.body).toBe(200);
    expect(await workspaceA()).toMatchObject({ status: "active" });
  });

  it("the platform console locks directly with admin_lock and a reason", async () => {
    const { rowVersion } = await workspaceA();
    const locked = await asPlatform("a", {
      status: "read_only",
      expectedRowVersion: rowVersion,
      reason: "Chargeback under review",
    });
    expect(locked.statusCode, locked.body).toBe(200);
    expect(locked.json()).toMatchObject({ workspace: { status: "read_only", rowVersion: rowVersion + 1 } });
    const audits = await handle.db
      .select({ metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, "a"), eq(auditLogs.action, "workspace.status_updated")));
    expect(audits.map((a) => a.metadata)).toContainEqual(
      expect.objectContaining({ command: "admin_lock", reason: "Chargeback under review" }),
    );
  });
});
