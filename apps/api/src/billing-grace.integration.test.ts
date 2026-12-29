/**
 * B7a: one grace check. The workspace is locked before any invoice (the order
 * a payment takes), overdue plan invoices count, and a payment racing the
 * check ends the same whichever comes first.
 */
import {
  and,
  auditLogs,
  DEFAULT_PLAN_CONFIG,
  eq,
  isNull,
  notificationPreferences,
  notifications,
  users,
  waitForLockWaits,
  workspaceInvoices,
  workspaces,
} from "@repo/db/testing";
import { runGraceCheck as sharedGraceCheck, voidStaleStorageInvoices } from "@repo/commands";
import { createRepository } from "@repo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { consumeEmail, type OutgoingEmail } from "@repo/events/consumers";
import { consumerEventOf, eventRows, runInbox } from "../test/consume.js";
import { app, cookie, handle, signedWebhook, startHarness, stopHarness } from "../test/fixtures.js";
import { inOrder } from "../test/in-order.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const DAY = 86_400_000;
/** Held the way the billing commands hold a workspace (§6.6), so key-share inserts do not queue behind it. */
const WORKSPACE_A = { table: "workspaces", id: "a", lock: "FOR NO KEY UPDATE" } as const;
let events = 0;

const workspaceA = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!;
const invoice = async (id: string) =>
  (await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, id)))[0]!;
const auditsOf = (action: string, targetId: string) =>
  handle.db
    .select({ metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(and(eq(auditLogs.action, action), eq(auditLogs.targetId, targetId)));

const runGrace = () =>
  app.inject({
    method: "POST",
    url: "/api/v1/platform/workspaces/a/billing/run-grace-check",
    headers: { cookie },
  });
const pay = (invoiceId: string, amountCents = 9900) =>
  signedWebhook("manual", {
    eventId: `evt-grace-${++events}`,
    eventType: "invoice.paid",
    workspaceId: "a",
    invoiceId,
    amountCents,
    currency: "USD",
  });

const planInvoice = (id: string, status: "open" | "overdue", daysPastDue: number) =>
  handle.db.insert(workspaceInvoices).values({
    id,
    workspaceId: "a",
    amountCents: 9900,
    status,
    dueAt: new Date(Date.now() - daysPastDue * DAY),
  });

beforeEach(async () => {
  await handle.db.delete(workspaceInvoices).where(eq(workspaceInvoices.workspaceId, "a"));
  await handle.db
    .update(workspaces)
    .set({ status: "active", lockSource: null, planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: 9900 } })
    .where(eq(workspaces.id, "a"));
  await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test"));
});

describe("the grace check takes the workspace lock first", () => {
  it("has touched no invoice row while it waits for the workspace", async () => {
    await planInvoice("lock-order", "open", 8);
    const holder = await handle.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM workspaces WHERE id = 'a' FOR NO KEY UPDATE");
      const grace = Promise.resolve(runGrace());
      await waitForLockWaits(handle.pool, 1);
      // A payment locks the workspace and then this invoice. If the check already holds the invoice, the two deadlock.
      const probe = await handle.pool.connect();
      try {
        await probe.query("BEGIN");
        await expect(probe.query("SELECT id FROM workspace_invoices WHERE id = 'lock-order' FOR UPDATE NOWAIT")).resolves.toBeTruthy();
      } finally {
        await probe.query("ROLLBACK");
        probe.release();
      }
      await holder.query("COMMIT");
      const response = await grace;
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ transitionedToReadOnly: true, overdueCount: 1 });
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });
});

describe("a payment", () => {
  it("does not wait for a tenant's insert, which holds the workspace FOR KEY SHARE", async () => {
    await planInvoice("lock-mode", "overdue", 1);
    await handle.db.update(workspaces).set({ status: "past_due" }).where(eq(workspaces.id, "a"));
    const insert = await handle.pool.connect();
    let paid: ReturnType<typeof pay> | undefined;
    try {
      await insert.query("BEGIN");
      await insert.query("SELECT id FROM workspaces WHERE id = 'a' FOR KEY SHARE");
      paid = Promise.resolve(pay("lock-mode")) as unknown as ReturnType<typeof pay>;
      const waited = new Promise((resolve) => setTimeout(resolve, 10_000, "waited for the insert"));
      expect(await Promise.race([paid.then((response) => response.statusCode), waited])).toBe(200);
      expect(await workspaceA()).toMatchObject({ status: "active" });
    } finally {
      await insert.query("ROLLBACK");
      insert.release();
      await paid;
    }
  });
});

describe("what the owners are told", () => {
  const titles = async (...aggregates: string[]) => {
    await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"));
    await runInbox(handle, aggregates);
    return (await handle.db.select().from(notifications).where(eq(notifications.workspaceId, "a"))).map((row) => row.title).sort();
  };

  it("an open invoice, once a day however many checks run at once; never a storage one", async () => {
    await planInvoice("remind", "open", -3);
    await planInvoice("remind-late", "open", 1);
    await handle.db.insert(workspaceInvoices).values({ id: "remind-storage", workspaceId: "a", amountCents: 1, kind: "storage", storageGb: 5, status: "open", dueAt: new Date() });
    const [a, b] = await inOrder(WORKSPACE_A, runGrace, runGrace);
    expect([a.statusCode, b.statusCode, (await runGrace()).statusCode]).toEqual([200, 200, 200]);
    expect((await eventRows(handle, ["remind", "remind-late", "remind-storage"])).map((row) => row.payload)).toEqual([
      { invoiceId: "remind", daysLeft: 3 },
      { invoiceId: "remind-late", kind: "overdue" },
    ]);
    // The next day is another reminder.
    await handle.db.update(workspaceInvoices).set({ dueAt: new Date(Date.now() + 2 * DAY) }).where(eq(workspaceInvoices.id, "remind"));
    await runGrace();
    expect(await eventRows(handle, ["remind"])).toHaveLength(2);
    // Two reminders of one invoice fold; both are still rows.
    expect(await titles("remind", "remind-late")).toEqual(["Invoice due in 2 days", "Invoice due in 3 days", "Payment overdue — grace period running"]);
  });

  it("an overdue invoice inside its grace, in the Inbox and by email, with the day it locks", async () => {
    await planInvoice("grace-mail", "overdue", 5);
    await runGrace();
    const [event, ...more] = await eventRows(handle, ["grace-mail"]);
    expect([event!.payload, more]).toEqual([{ invoiceId: "grace-mail", kind: "three_days_left" }, []]);
    const mails: OutgoingEmail[] = [];
    // The mail is sent once, however often its job is tried.
    const send = (row = event) => consumeEmail({ db: handle.db, deliver: async (mail) => (mails.push(mail), {}) }, consumerEventOf(row!));
    await send();
    await send();
    const day = new Date(Date.now() + 2 * DAY).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    expect(mails).toMatchObject([{ to: "maya@starship.test", subject: "Pay soon to keep the workspace writable", body: expect.stringContaining(day) }]);
    expect(await titles("grace-mail")).toEqual(["Pay soon to keep the workspace writable"]);
    // Locked before it was delivered: another notice says so, and this one would be wrong.
    await planInvoice("grace-locked", "overdue", 1);
    await runGrace();
    const [stale] = await eventRows(handle, ["grace-locked"]);
    expect(stale!.payload).toEqual({ invoiceId: "grace-locked", kind: "overdue" });
    await handle.db.update(workspaces).set({ status: "read_only", lockSource: "overdue" }).where(eq(workspaces.id, "a"));
    mails.length = 0;
    await send(stale);
    expect([mails, await titles("grace-locked")]).toEqual([[], []]);
    await handle.db.update(workspaces).set({ status: "active", lockSource: null }).where(eq(workspaces.id, "a"));
    // At night too: each reminder is written once, so one that quiet hours kept back would never go (Q2b).
    await planInvoice("grace-night", "overdue", 1);
    await runGrace();
    const [night] = await eventRows(handle, ["grace-night"]);
    const [owner] = await handle.db.select().from(users).where(eq(users.email, "maya@starship.test"));
    const hour = new Date().getUTCHours();
    const quiet = { quietHoursStart: hour, quietHoursEnd: (hour + 2) % 24 };
    await handle.db
      .insert(notificationPreferences)
      .values({ id: "quiet", workspaceId: "a", userId: owner!.id, unsubscribeToken: "quiet", ...quiet })
      .onConflictDoUpdate({ target: [notificationPreferences.workspaceId, notificationPreferences.userId], set: quiet });
    await send(night);
    expect(mails).toMatchObject([{ subject: "Payment overdue — grace period running" }]);
    // Paid before the mail went: nobody is chased.
    await planInvoice("grace-paid", "overdue", 1);
    await runGrace();
    const [late] = await eventRows(handle, ["grace-paid"]);
    await pay("grace-paid");
    mails.length = 0;
    await send(late);
    expect(mails).toEqual([]);
  });

  it("the end of the grace period, by whichever check found it", async () => {
    await planInvoice("ended", "overdue", 9);
    // What the worker's hourly job runs.
    await sharedGraceCheck(createRepository(handle.db).systemScope("a", "test"), { actorUserId: null });
    const [event] = (await eventRows(handle, ["a"], ["workspace.grace_ended"])).slice(-1);
    expect(event!.payload).toEqual({ invoiceIds: ["ended"] });
    expect(await titles("a")).toContain("Workspace is now read-only");
  });
});

describe("a payment racing the grace check, both orders forced", () => {
  it("payment first: the invoice is paid, the check finds nothing and the workspace stays active", async () => {
    await planInvoice("race-pay-first", "open", 8);
    const locksBefore = (await auditsOf("workspace.grace_read_only", "a")).length;
    const [paid, grace] = await inOrder(WORKSPACE_A, () => pay("race-pay-first"), runGrace);
    expect(paid.statusCode, paid.body).toBe(200);
    expect(grace.statusCode, grace.body).toBe(200);
    expect(grace.json()).toEqual({ transitionedToReadOnly: false, overdueCount: 0 });
    expect(await invoice("race-pay-first")).toMatchObject({ status: "paid" });
    expect(await workspaceA()).toMatchObject({ status: "active", lockSource: null });
    expect(await auditsOf("workspace.grace_read_only", "a")).toHaveLength(locksBefore);
  });

  it("check first: the workspace locks, then the payment lifts the overdue lock", async () => {
    await planInvoice("race-grace-first", "open", 8);
    const [grace, paid] = await inOrder(WORKSPACE_A, runGrace, () => pay("race-grace-first"));
    expect(grace.statusCode, grace.body).toBe(200);
    expect(grace.json()).toEqual({ transitionedToReadOnly: true, overdueCount: 1 });
    expect(paid.statusCode, paid.body).toBe(200);
    expect(paid.json()).toMatchObject({ applied: true });
    expect(await invoice("race-grace-first")).toMatchObject({ status: "paid" });
    expect(await workspaceA()).toMatchObject({ status: "active", lockSource: null });
    const steps = (await auditsOf("workspace.grace_read_only", "a"))
      .filter((a) => (a.metadata as { invoiceIds?: string[] }).invoiceIds?.includes("race-grace-first"))
      .map((a) => (a.metadata as { command: string }).command);
    expect(steps.sort()).toEqual(["lock", "mark_past_due"]);
  });
});

describe("a stale storage order racing a payment, both orders forced", () => {
  const stale = (id: string) =>
    handle.db.insert(workspaceInvoices).values({
      id,
      workspaceId: "a",
      amountCents: 500,
      kind: "storage", storageGb: 1,
      status: "open",
      dueAt: new Date(Date.now() + DAY),
      createdAt: new Date(Date.now() - 8 * DAY),
    });
  const quotaBytes = async () => (await workspaceA()).planConfig.storageQuotaBytes;
  const voidJob = () => voidStaleStorageInvoices(createRepository(handle.db).systemScope("a", "void stale storage invoices"));

  it("payment first: the invoice is paid and the job voids nothing", async () => {
    await stale("storage-pay-first");
    const before = await quotaBytes();
    const [paid, voided] = await inOrder(WORKSPACE_A, () => pay("storage-pay-first", 500), voidJob);
    expect(paid.statusCode, paid.body).toBe(200);
    expect(voided).toEqual([]);
    expect(await invoice("storage-pay-first")).toMatchObject({ status: "paid" });
    expect(await quotaBytes()).toBe(before + 1_000_000_000);
  });

  it("void first: the payment is still honoured, the space added once and one audit row says so", async () => {
    await stale("storage-void-first");
    const before = await quotaBytes();
    const [voided, paid] = await inOrder(WORKSPACE_A, voidJob, () => pay("storage-void-first", 500));
    expect(voided).toEqual(["storage-void-first"]);
    expect(paid.statusCode, paid.body).toBe(200);
    expect(await invoice("storage-void-first")).toMatchObject({ status: "paid" });
    expect(await quotaBytes()).toBe(before + 1_000_000_000);
    const audits = await auditsOf("billing.invoice_paid", "storage-void-first");
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({ paidAfterVoid: true });
  });
});

it("every row written here for no user names who it was instead (B8)", async () => {
  const rows = await handle.db.select().from(auditLogs).where(isNull(auditLogs.actorUserId));
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((row) => !row.metadata.actor).map((row) => row.action)).toEqual([]);
});
