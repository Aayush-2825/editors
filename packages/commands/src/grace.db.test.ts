/**
 * B7a against a real database: which workspaces the grace check locks, which
 * invoices it marks, and which storage invoices the hourly job voids.
 */
import { randomUUID } from "node:crypto";
import { and, auditLogs, createRepository, eq, outboxEvents, workspaceInvoices, workspaces, type ScopedRepository } from "@repo/db";
import { createTestDatabase, type TestDatabase } from "@repo/db/testing";
import type { WorkspaceLockSource, WorkspaceStatus } from "@repo/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { remindOfGrace, runGraceCheck, voidStaleStorageInvoices } from "./index.js";

let database: TestDatabase;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const scope = (workspaceId: string): ScopedRepository =>
  createRepository(database.migrator.db).systemScope(workspaceId, "grace test");

beforeAll(async () => {
  database = await createTestDatabase("commands_grace");
}, 60_000);
afterAll(async () => {
  await database?.drop();
});

interface Invoice {
  kind: "plan" | "storage";
  status: "open" | "overdue" | "paid" | "void";
  dueDaysAgo: number;
  /** Days from now of the date an admin gave it. */
  graceInDays?: number;
}
const GRACE_CASES: Array<{
  name: string;
  workspace: { status: WorkspaceStatus; lockSource?: WorkspaceLockSource | null };
  invoice: Invoice;
  expect: { invoice: string; workspace: WorkspaceStatus; locked: boolean; auditRows: number };
}> = [
  { name: "an open plan invoice 8 days past due locks an active workspace in two steps",
    workspace: { status: "active" }, invoice: { kind: "plan", status: "open", dueDaysAgo: 8 },
    expect: { invoice: "overdue", workspace: "read_only", locked: true, auditRows: 2 } },
  { name: "an overdue plan invoice (failed payment) 8 days past due locks a past_due workspace",
    workspace: { status: "past_due" }, invoice: { kind: "plan", status: "overdue", dueDaysAgo: 8 },
    expect: { invoice: "overdue", workspace: "read_only", locked: true, auditRows: 1 } },
  { name: "an overdue plan invoice on an active workspace locks it too",
    workspace: { status: "active" }, invoice: { kind: "plan", status: "overdue", dueDaysAgo: 30 },
    expect: { invoice: "overdue", workspace: "read_only", locked: true, auditRows: 2 } },
  { name: "an open plan invoice 6 days past due is still inside the grace period",
    workspace: { status: "active" }, invoice: { kind: "plan", status: "open", dueDaysAgo: 6 },
    expect: { invoice: "open", workspace: "active", locked: false, auditRows: 0 } },
  { name: "an overdue plan invoice 6 days past due leaves a past_due workspace writable",
    workspace: { status: "past_due" }, invoice: { kind: "plan", status: "overdue", dueDaysAgo: 6 },
    expect: { invoice: "overdue", workspace: "past_due", locked: false, auditRows: 0 } },
  { name: "an invoice 30 days past due whose grace was extended to tomorrow is not locked for",
    workspace: { status: "past_due" }, invoice: { kind: "plan", status: "overdue", dueDaysAgo: 30, graceInDays: 1 },
    expect: { invoice: "overdue", workspace: "past_due", locked: false, auditRows: 0 } },
  { name: "an invoice whose extended grace ended yesterday is",
    workspace: { status: "past_due" }, invoice: { kind: "plan", status: "overdue", dueDaysAgo: 30, graceInDays: -1 },
    expect: { invoice: "overdue", workspace: "read_only", locked: true, auditRows: 1 } },
  { name: "an invoice not yet due is left alone",
    workspace: { status: "active" }, invoice: { kind: "plan", status: "open", dueDaysAgo: -3 },
    expect: { invoice: "open", workspace: "active", locked: false, auditRows: 0 } },
  { name: "an unpaid storage purchase never locks anyone",
    workspace: { status: "active" }, invoice: { kind: "storage", status: "open", dueDaysAgo: 30 },
    expect: { invoice: "open", workspace: "active", locked: false, auditRows: 0 } },
  { name: "a paid plan invoice is not owed",
    workspace: { status: "active" }, invoice: { kind: "plan", status: "paid", dueDaysAgo: 30 },
    expect: { invoice: "paid", workspace: "active", locked: false, auditRows: 0 } },
  { name: "a void plan invoice is not owed",
    workspace: { status: "active" }, invoice: { kind: "plan", status: "void", dueDaysAgo: 30 },
    expect: { invoice: "void", workspace: "active", locked: false, auditRows: 0 } },
  { name: "an admin lock is left alone, and the open invoice with it",
    workspace: { status: "read_only", lockSource: "admin" }, invoice: { kind: "plan", status: "open", dueDaysAgo: 30 },
    expect: { invoice: "open", workspace: "read_only", locked: false, auditRows: 0 } },
  { name: "an overdue lock is already in place",
    workspace: { status: "read_only", lockSource: "overdue" }, invoice: { kind: "plan", status: "overdue", dueDaysAgo: 30 },
    expect: { invoice: "overdue", workspace: "read_only", locked: false, auditRows: 0 } },
  { name: "a suspended workspace is left alone",
    workspace: { status: "suspended" }, invoice: { kind: "plan", status: "open", dueDaysAgo: 30 },
    expect: { invoice: "open", workspace: "suspended", locked: false, auditRows: 0 } },
];

describe("runGraceCheck", () => {
  it.each(GRACE_CASES)("$name", async (row) => {
    const workspaceId = randomUUID();
    const invoiceId = randomUUID();
    const { db } = database.migrator;
    await db.insert(workspaces).values({
      id: workspaceId,
      name: "Grace",
      slug: `grace-${workspaceId}`,
      status: row.workspace.status,
      lockSource: row.workspace.lockSource ?? null,
    });
    await db.insert(workspaceInvoices).values({
      id: invoiceId,
      workspaceId,
      amountCents: 9900,
      status: row.invoice.status,
      dueAt: ago(row.invoice.dueDaysAgo),
      voidedAt: row.invoice.status === "void" ? ago(1) : null,
      graceUntil: row.invoice.graceInDays === undefined ? null : ago(-row.invoice.graceInDays),
      ...(row.invoice.kind === "storage" ? { kind: "storage" as const, storageGb: 1 } : {}),
    });

    const result = await runGraceCheck(scope(workspaceId), { actorUserId: null });
    expect(result.transitionedToReadOnly).toBe(row.expect.locked);
    expect(result.overdueCount).toBe(row.expect.locked ? 1 : 0);

    const [invoice] = await db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, invoiceId));
    const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    const changes = await db
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.type, "workspace.status_changed"), eq(outboxEvents.aggregateId, workspaceId)));
    expect(changes.map((event) => event.payload)).toEqual(row.expect.locked ? [{ from: row.workspace.status, to: "read_only" }] : []);
    expect(invoice!.status).toBe(row.expect.invoice);
    expect(workspace!.status).toBe(row.expect.workspace);
    if (row.expect.locked) expect(workspace!.lockSource).toBe("overdue");
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.targetId, workspaceId));
    expect(audits.filter((a) => a.action === "workspace.grace_read_only")).toHaveLength(row.expect.auditRows);

    // A second run changes nothing.
    const again = await runGraceCheck(scope(workspaceId), { actorUserId: null });
    expect(again).toEqual({ overdueCount: 0, invoiceIds: [], transitionedToReadOnly: false });
    const afterwards = await db.select().from(auditLogs).where(eq(auditLogs.targetId, workspaceId));
    expect(afterwards).toHaveLength(audits.length);
  });
});

describe("remindOfGrace", () => {
  /** A workspace with one invoice, due so many days ago; and what an hourly check tells on each of the days. */
  async function told(days: readonly number[], set: Partial<typeof workspaceInvoices.$inferInsert> = {}, status: WorkspaceStatus = "past_due") {
    const [workspaceId, id] = [randomUUID(), randomUUID()];
    const { db } = database.migrator;
    await db.insert(workspaces).values({ id: workspaceId, name: "Remind", slug: `remind-${workspaceId}`, status, lockSource: status === "read_only" ? "admin" : null });
    const due = Date.now();
    await db.insert(workspaceInvoices).values({ id, workspaceId, amountCents: 9900, status: "overdue", dueAt: new Date(due), ...set });
    const kinds: string[][] = [];
    for (const day of days) {
      const now = new Date(due + day * DAY);
      kinds.push((await remindOfGrace(scope(workspaceId), now)).map((sent) => sent.kind));
      // An hour later, or a job that is tried again.
      expect(await remindOfGrace(scope(workspaceId), now)).toEqual([]);
    }
    const events = await db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, id));
    expect(events.map((event) => event.payload)).toEqual(kinds.flat().map((kind) => ({ invoiceId: id, kind })));
    return kinds;
  }

  it("goes once when the invoice becomes overdue and once when three days are left", async () => {
    expect(await told([-1, 0.01, 1, 3.9, 4, 5, 6.9, 7, 8])).toEqual([[], ["overdue"], [], [], ["three_days_left"], [], [], [], []]);
  });

  it("counts from the date an admin gave, for an open invoice as for a failed one", async () => {
    expect(await told([1, 8, 16.9, 17, 19, 20], { status: "open", graceUntil: ago(-20) })).toEqual([["overdue"], [], [], ["three_days_left"], [], []]);
  });

  it("is one reminder, the last, when the job was down until then", async () => {
    expect(await told([5, 6])).toEqual([["three_days_left"], []]);
  });

  it.each<[string, Partial<typeof workspaceInvoices.$inferInsert>, WorkspaceStatus]>([
    ["a paid invoice", { status: "paid" }, "active"],
    ["a void invoice", { status: "void", voidedAt: new Date() }, "active"],
    ["storage, which never locks anyone", { status: "open", kind: "storage", storageGb: 1 }, "active"],
    ["a workspace that is locked already", {}, "read_only"],
    ["a suspended workspace", {}, "suspended"],
  ])("never for %s", async (_name, set, status) => {
    expect(await told([1, 5], set, status)).toEqual([[], []]);
  });
});

describe("voidStaleStorageInvoices", () => {
  const seed = async (rows: Array<{ id: string; storage: boolean; status: "open" | "overdue" | "paid" | "void"; ageDays: number }>) => {
    const workspaceId = randomUUID();
    const { db } = database.migrator;
    await db.insert(workspaces).values({ id: workspaceId, name: "Void", slug: `void-${workspaceId}` });
    await db.insert(workspaceInvoices).values(
      rows.map((row) => ({
        id: `${workspaceId}:${row.id}`,
        workspaceId,
        amountCents: 500,
        status: row.status,
        dueAt: ago(-3),
        createdAt: new Date(Date.now() - row.ageDays * DAY),
        ...(row.storage ? { kind: "storage" as const, storageGb: 1 } : {}),
      })),
    );
    return workspaceId;
  };
  const statuses = async (workspaceId: string) =>
    Object.fromEntries(
      (await database.migrator.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, workspaceId))).map(
        (row) => [row.id.split(":")[1], row.status],
      ),
    );

  it("voids a storage invoice open for 7 days and a minute, not one open for 6 days, and never a plan invoice", async () => {
    const workspaceId = await seed([
      { id: "storage-old", storage: true, status: "open", ageDays: 7 + 1 / 1440 },
      { id: "storage-6d", storage: true, status: "open", ageDays: 6 },
      { id: "storage-paid", storage: true, status: "paid", ageDays: 30 },
      { id: "plan-old", storage: false, status: "open", ageDays: 90 },
      { id: "plan-overdue", storage: false, status: "overdue", ageDays: 90 },
    ]);
    const voided = await voidStaleStorageInvoices(scope(workspaceId));
    expect(voided).toEqual([`${workspaceId}:storage-old`]);
    expect(await statuses(workspaceId)).toEqual({
      "storage-old": "void",
      "storage-6d": "open",
      "storage-paid": "paid",
      "plan-old": "open",
      "plan-overdue": "overdue",
    });
    const audits = await database.migrator.db.select().from(auditLogs).where(eq(auditLogs.action, "billing.invoice_voided_stale"));
    expect(audits.filter((a) => a.targetId === `${workspaceId}:storage-old`)).toHaveLength(1);
    expect(await voidStaleStorageInvoices(scope(workspaceId))).toEqual([]);
  });
});
