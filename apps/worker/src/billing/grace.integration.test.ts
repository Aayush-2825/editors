/**
 * B7a: the hourly job locks every workspace with a plan invoice past its grace
 * period (overdue ones included) through the shared grace check, takes the
 * workspace lock before any invoice, and voids storage orders left unpaid
 * for more than 7 days, never a plan invoice.
 */
import {
  auditLogs,
  createTestDatabase,
  eq,
  isNull,
  waitForLockWaits,
  workspaceInvoices,
  workspaces,
  type DbClientHandle,
  type TestDatabase,
} from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { enforceOverdueGracePeriods, remindOfGracePeriods, voidStaleStorageInvoicesOf } from "./metering.js";

let database: TestDatabase;
let handle: DbClientHandle;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const workspaceRows = [
  { id: "w-open", status: "active" as const },
  { id: "w-failed", status: "past_due" as const },
  { id: "w-admin", status: "read_only" as const, lockSource: "admin" as const },
  { id: "w-recent", status: "active" as const },
  { id: "w-storage", status: "active" as const },
];

beforeAll(async () => {
  database = await createTestDatabase("worker_grace");
  handle = database.runtime;
  const { db } = database.migrator;
  for (const ws of workspaceRows) {
    await db.insert(workspaces).values({ name: ws.id, slug: ws.id, ...ws });
  }
  await db.insert(workspaceInvoices).values([
    { id: "i-open", workspaceId: "w-open", amountCents: 100, status: "open", dueAt: ago(8) },
    // What a failed payment leaves: overdue, not open.
    { id: "i-failed", workspaceId: "w-failed", amountCents: 100, status: "overdue", dueAt: ago(8) },
    { id: "i-admin", workspaceId: "w-admin", amountCents: 100, status: "open", dueAt: ago(8) },
    { id: "i-recent", workspaceId: "w-recent", amountCents: 100, status: "open", dueAt: ago(2) },
    { id: "i-storage-old", workspaceId: "w-storage", amountCents: 500, storageGb: 1, status: "open", dueAt: ago(30), createdAt: ago(8) },
    { id: "i-storage-new", workspaceId: "w-storage", amountCents: 500, storageGb: 1, status: "open", dueAt: ago(30), createdAt: ago(6) },
    { id: "i-plan-ancient", workspaceId: "w-storage", amountCents: 100, status: "open", dueAt: ago(-1), createdAt: ago(400) },
  ]);
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

const statusOf = async (id: string) =>
  (await handle.db.select().from(workspaces).where(eq(workspaces.id, id)))[0]!;
const invoiceStatus = async (id: string) =>
  (await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, id)))[0]!.status;

describe("the hourly grace job", () => {
  it("takes the workspace lock before any invoice", async () => {
    const holder = await handle.pool.connect();
    const probe = await handle.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM workspaces WHERE id = 'w-open' FOR NO KEY UPDATE");
      const job = enforceOverdueGracePeriods(handle.db);
      await waitForLockWaits(handle.pool, 1);
      // A payment locks the workspace and then the invoice; if the job already holds the invoice they deadlock.
      await probe.query("BEGIN");
      await expect(probe.query("SELECT id FROM workspace_invoices WHERE id = 'i-open' FOR UPDATE NOWAIT")).resolves.toBeTruthy();
      await probe.query("ROLLBACK");
      await holder.query("COMMIT");
      expect((await job).sort()).toEqual(["w-failed", "w-open"]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
      probe.release();
    }
  });

  it("locked the open and the overdue workspace and left the others", async () => {
    expect(await statusOf("w-open")).toMatchObject({ status: "read_only", lockSource: "overdue" });
    expect(await statusOf("w-failed")).toMatchObject({ status: "read_only", lockSource: "overdue" });
    expect(await statusOf("w-admin")).toMatchObject({ status: "read_only", lockSource: "admin" });
    expect(await statusOf("w-recent")).toMatchObject({ status: "active" });
    expect(await statusOf("w-storage")).toMatchObject({ status: "active" });
    expect(await invoiceStatus("i-open")).toBe("overdue");
    expect(await invoiceStatus("i-admin")).toBe("open");
  });

  it("finds nothing the second time", async () => {
    expect(await enforceOverdueGracePeriods(handle.db)).toEqual([]);
  });
});

describe("the hourly reminders", () => {
  it("name each overdue plan invoice inside its grace, once", async () => {
    expect(await remindOfGracePeriods(handle.db)).toEqual([{ invoiceId: "i-recent", kind: expect.any(String) }]);
    expect(await remindOfGracePeriods(handle.db)).toEqual([]);
  });
});

describe("the hourly void job", () => {
  it("voids the storage order open for more than 7 days, and nothing else", async () => {
    expect(await voidStaleStorageInvoicesOf(handle.db)).toEqual(["i-storage-old"]);
    expect(await invoiceStatus("i-storage-old")).toBe("void");
    expect(await invoiceStatus("i-storage-new")).toBe("open");
    expect(await invoiceStatus("i-plan-ancient")).toBe("open");
    expect(await invoiceStatus("i-open")).toBe("overdue");
    expect(await voidStaleStorageInvoicesOf(handle.db)).toEqual([]);
  });
});

it("every row written here for no user names who it was instead (B8)", async () => {
  const rows = await handle.db.select().from(auditLogs).where(isNull(auditLogs.actorUserId));
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((row) => !row.metadata.actor).map((row) => row.action)).toEqual([]);
});
