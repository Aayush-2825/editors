/** The owner buying storage (`billing_purchase_storage`); capacity comes only from payment. */
import { randomUUID } from "node:crypto";
import {
  and,
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  eq,
  users,
  workspaceInvoices,
  workspaceMembers,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarness, stopHarness } from "../test/fixtures.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const QUOTA = DEFAULT_PLAN_CONFIG.storageQuotaBytes;
const priced = { ...DEFAULT_PLAN_CONFIG, storagePricePerGbCents: 500 };

const buy = (payload: object, key: string = randomUUID()) =>
  app.inject({
    method: "POST",
    url: "/api/v1/workspace/billing/storage",
    headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": key },
    payload,
  });

const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) =>
  handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));
const setRole = (role: "agency_owner" | "project_manager" | "editor") =>
  handle.db.update(workspaceMembers).set({ role }).where(eq(workspaceMembers.id, "member-a"));
const invoicesOfA = () =>
  handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));
const workspaceA = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!;
const quota = async () => (await workspaceA()).planConfig.storageQuotaBytes;

beforeEach(async () => {
  await handle.db.delete(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));
  await setRole("agency_owner");
  await setWorkspace({ status: "active", lockSource: null, planConfig: priced });
});

describe("buying storage", () => {
  it("bills GB times the price, ignores a client amount and grants nothing yet", async () => {
    const response = await buy({ gigabytes: 20, amountCents: 1, currency: "XXX" });
    expect(response.statusCode, response.body).toBe(201);
    const [invoice] = await invoicesOfA();
    expect(invoice).toMatchObject({ amountCents: 10_000, currency: "USD", storageGb: 20, status: "open" });
    expect(await quota()).toBe(QUOTA);
    const audits = await handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, invoice!.id), eq(auditLogs.action, "billing.storage_purchase_requested")));
    expect(audits).toHaveLength(1);
  });

  it("makes one invoice for a repeated request", async () => {
    const key = randomUUID();
    const first = await buy({ gigabytes: 5 }, key);
    const replay = await buy({ gigabytes: 5 }, key);
    expect(replay.json()).toEqual(first.json());
    expect(await invoicesOfA()).toHaveLength(1);
  });

  it.each([0, 1001, 1.5])("rejects %s GB", async (gigabytes) => {
    expect((await buy({ gigabytes })).statusCode).toBe(400);
  });

  it.each(["project_manager", "editor"] as const)("is 403 for a %s", async (role) => {
    await setRole(role);
    const response = await buy({ gigabytes: 1 });
    expect(response.statusCode, response.body).toBe(403);
    expect(await invoicesOfA()).toEqual([]);
  });

  it("works in a read-only workspace", async () => {
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    expect((await buy({ gigabytes: 1 })).statusCode).toBe(201);
  });

  it("is 409 while storage has no price", async () => {
    await setWorkspace({ planConfig: DEFAULT_PLAN_CONFIG });
    const response = await buy({ gigabytes: 1 });
    expect(response.json()).toMatchObject({ code: "STORAGE_PRICE_NOT_SET" });
    expect(response.statusCode).toBe(409);
  });

  it("allows three unpaid storage invoices, also when asked at once", async () => {
    const statuses = (await Promise.all([1, 2, 3, 4, 5].map(() => buy({ gigabytes: 1 })))).map((r) => r.statusCode);
    expect(statuses.sort()).toEqual([201, 201, 201, 409, 409]);
    expect(await invoicesOfA()).toHaveLength(3);
    expect((await buy({ gigabytes: 1 })).json()).toMatchObject({ code: "STORAGE_INVOICE_LIMIT" });
  });
});

let events = 0;
const webhook = (
  eventType: "invoice.paid" | "invoice.payment_failed",
  invoiceId: string,
  paid: { amountCents?: number; currency?: string } = {},
  eventId = `evt-${++events}`,
) =>
  app.inject({
    method: "POST",
    url: "/api/v1/webhooks/billing/manual",
    payload: { eventId, eventType, workspaceId: "a", invoiceId, ...paid },
  });

const storageInvoice = async (gigabytes: number) => {
  const response = await buy({ gigabytes });
  expect(response.statusCode, response.body).toBe(201);
  return (response.json() as { invoice: { id: string } }).invoice.id;
};
const due = (gigabytes: number) => ({ amountCents: gigabytes * 500, currency: "usd" });

/** A plan invoice already past its grace period. */
const overduePlanInvoice = async (id: string) => {
  await handle.db.insert(workspaceInvoices).values({
    id,
    workspaceId: "a",
    amountCents: 9900,
    status: "overdue",
    dueAt: new Date(Date.now() - 8 * 86_400_000),
  });
  return { amountCents: 9900, currency: "USD" };
};
const invoiceById = async (id: string) => (await invoicesOfA()).find((i) => i.id === id)!;

describe("payment confirmation", () => {
  it("adds the storage once, for a replay and for a second event", async () => {
    const id = await storageInvoice(20);
    for (const eventId of [`${id}-1`, `${id}-1`, `${id}-2`]) {
      expect((await webhook("invoice.paid", id, due(20), eventId)).statusCode).toBe(200);
    }
    expect(await invoiceById(id)).toMatchObject({ status: "paid" });
    expect(await quota()).toBe(QUOTA + 20 * 1_000_000_000);
  });

  it("adds the storage once when events arrive together", async () => {
    const id = await storageInvoice(7);
    const same = `${id}-same`;
    const responses = await Promise.all(
      [same, same, `${id}-other`, `${id}-third`].map((eventId) => webhook("invoice.paid", id, due(7), eventId)),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect(await quota()).toBe(QUOTA + 7 * 1_000_000_000);
  });

  it("adds both of two different purchases paid together", async () => {
    const [first, second] = [await storageInvoice(1), await storageInvoice(2)];
    await Promise.all([webhook("invoice.paid", first, due(1)), webhook("invoice.paid", second, due(2))]);
    expect(await quota()).toBe(QUOTA + 3 * 1_000_000_000);
  });

  it.each([
    ["amount", { amountCents: 1, currency: "USD" }],
    ["currency", { amountCents: 10_000, currency: "INR" }],
  ])("changes nothing but the audit log when the %s differs", async (_what, paid) => {
    const id = await storageInvoice(20);
    const response = await webhook("invoice.paid", id, paid);
    expect(response.json()).toMatchObject({ applied: false });
    expect(await invoiceById(id)).toMatchObject({ status: "open", paidAt: null });
    expect(await quota()).toBe(QUOTA);
    const audits = await handle.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.targetId, id), eq(auditLogs.action, "billing.payment_mismatch")));
    expect(audits).toHaveLength(1);
  });

  it("refuses a paid event without an amount and currency", async () => {
    const id = await storageInvoice(1);
    expect((await webhook("invoice.paid", id)).statusCode).toBe(400);
    expect(await invoiceById(id)).toMatchObject({ status: "open" });
  });

  it("leaves a storage invoice open when its payment fails", async () => {
    const id = await storageInvoice(1);
    expect((await webhook("invoice.payment_failed", id)).statusCode).toBe(200);
    expect(await invoiceById(id)).toMatchObject({ status: "open" });
    expect((await workspaceA()).status).toBe("active");
  });

  it("does not reopen a paid invoice on a late payment_failed", async () => {
    const id = await storageInvoice(1);
    await webhook("invoice.paid", id, due(1));
    await webhook("invoice.payment_failed", id);
    expect(await invoiceById(id)).toMatchObject({ status: "paid" });
  });
});

describe("what a payment unlocks", () => {
  const locked = (lockSource: "overdue" | "admin") => setWorkspace({ status: "read_only", lockSource });

  it("does not restore while another plan invoice is owed", async () => {
    const first = await overduePlanInvoice("owed-1");
    await overduePlanInvoice("owed-2");
    await locked("overdue");
    const storage = await storageInvoice(1);
    await webhook("invoice.paid", storage, due(1));
    await webhook("invoice.paid", "owed-1", first);
    expect((await workspaceA()).status).toBe("read_only");
    await webhook("invoice.paid", "owed-2", first);
    expect(await workspaceA()).toMatchObject({ status: "active", lockSource: null });
  });

  it("restores when the last two owed invoices are paid together", async () => {
    const paid = await overduePlanInvoice("both-1");
    await overduePlanInvoice("both-2");
    await locked("overdue");
    await Promise.all([webhook("invoice.paid", "both-1", paid), webhook("invoice.paid", "both-2", paid)]);
    expect((await workspaceA()).status).toBe("active");
  });

  it("never lifts an admin lock", async () => {
    const paid = await overduePlanInvoice("admin-locked");
    await locked("admin");
    expect((await webhook("invoice.paid", "admin-locked", paid)).json()).toMatchObject({ applied: true });
    expect(await workspaceA()).toMatchObject({ status: "read_only", lockSource: "admin" });
  });
});

describe("grace check", () => {
  it("ignores an overdue storage invoice", async () => {
    const id = await storageInvoice(1);
    await handle.db
      .update(workspaceInvoices)
      .set({ dueAt: new Date(Date.now() - 30 * 86_400_000) })
      .where(eq(workspaceInvoices.id, id));
    await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test"));
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/platform/workspaces/a/billing/run-grace-check",
      headers: { cookie },
    });
    expect(response.json()).toMatchObject({ overdueCount: 0, transitionedToReadOnly: false });
    expect(await invoiceById(id)).toMatchObject({ status: "open" });
    expect((await workspaceA()).status).toBe("active");
  });
});
