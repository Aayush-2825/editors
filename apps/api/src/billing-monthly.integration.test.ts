/**
 * The month's invoice (BILLING-AUTOMATION-PLAN §4, §5.2), and a payment an admin
 * records against a page the provider called paid (§5.4).
 */
import { randomUUID } from "node:crypto";
import { issueMonthlyInvoice, voidStaleStorageInvoices } from "@repo/commands";
import {
  auditLogs,
  billingPaymentAttempts,
  billingWebhookEvents,
  createRepository,
  DEFAULT_PLAN_CONFIG,
  editorLedgerEntries,
  eq,
  storageUsageSnapshots,
  users,
  workspaceBillingProfiles,
  workspaceInvoiceLines,
  workspaceInvoices,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { deliver, fakeProviders, testProviders } from "../test/providers.js";
import { queriesOf } from "../test/queries.js";

beforeAll(async () => {
  await startHarnessWith(undefined);
}, 60_000);
afterAll(stopHarness);

const PRICE = 9900;
const NOW = new Date("2027-03-07T10:00:00Z");
const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) => handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));
const run = (now = NOW) => issueMonthlyInvoice(createRepository(handle.db).systemScope("a", "test"), now);
const profile = async () => (await handle.db.select().from(workspaceBillingProfiles))[0]!;

beforeEach(async () => {
  fakeProviders.reset();
  await handle.db.update(users).set({ isPlatformAdmin: true }).where(eq(users.email, "maya@starship.test"));
  await handle.db.delete(workspaceBillingProfiles);
  await handle.db.delete(workspaceInvoices);
  await handle.db.delete(storageUsageSnapshots);
  await setWorkspace({
    status: "active",
    lockSource: null,
    planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: PRICE, currency: "USD", overagePricePerGbCents: 100 },
  });
  await handle.db.insert(workspaceBillingProfiles).values({ id: "bp", workspaceId: "a", automatic: true, periodDay: 5, nextPeriodStart: "2027-03-05" });
});

const snapshot = (day: string, overGb: number, over: Partial<typeof storageUsageSnapshots.$inferInsert> = {}) =>
  handle.db.insert(storageUsageSnapshots).values({
    id: randomUUID(),
    workspaceId: "a",
    billedBytes: (10 + overGb) * 1_000_000_000,
    previewBytes: 0,
    egressBytes: 0,
    snapshotDate: day,
    quotaBytes: 10_000_000_000,
    overageEnabled: true,
    ...over,
  });

describe("the month's invoice", () => {
  it("is written once per period, with its number, and moves the date on", async () => {
    const written = await run();
    expect(written.outcome).toBe("written");
    const [invoice] = await handle.db.select().from(workspaceInvoices);
    expect(invoice).toMatchObject({ kind: "plan", amountCents: PRICE, periodStart: "2027-03-05", periodEnd: "2027-04-04", number: expect.stringMatching(/^INV-/) });
    expect((await profile()).nextPeriodStart).toBe("2027-04-05");
    expect(await run()).toEqual({ outcome: "not_due" });

    // A date set back, as a restore would: the period that exists is not written again, voided or not.
    await handle.db.update(workspaceInvoices).set({ status: "void", voidedAt: new Date() });
    await handle.db.update(workspaceBillingProfiles).set({ nextPeriodStart: "2027-03-05" });
    expect(await run()).toMatchObject({ outcome: "exists" });
    expect(await handle.db.select().from(workspaceInvoices)).toHaveLength(1);
  });

  it("cannot exist twice for one period, whatever writes it", async () => {
    await run();
    const [first] = await handle.db.select().from(workspaceInvoices);
    await expect(handle.db.insert(workspaceInvoices).values({ ...first!, id: "copy", number: null })).rejects.toThrow();
  });

  it("charges the measured days above the allowance, and no other day", async () => {
    // February has 28 days: 28 GB over on one of them is 1 GB for the month.
    await snapshot("2027-02-05", 28);
    await snapshot("2027-02-06", 28, { overageEnabled: false });
    await snapshot("2027-02-07", 28, { quotaBytes: null });
    // Outside the past period.
    await snapshot("2027-03-05", 28);
    await run();
    const lines = await handle.db.select().from(workspaceInvoiceLines).orderBy(workspaceInvoiceLines.position);
    expect(lines.map((line) => [line.kind, line.amountCents])).toEqual([["plan", PRICE], ["overage", 100]]);
  });

  it("is not written behind a lock, without a price, or with automation off", async () => {
    await setWorkspace({ status: "read_only", lockSource: "admin" });
    expect(await run()).toEqual({ outcome: "locked" });
    await setWorkspace({ status: "active", lockSource: null, planConfig: { ...DEFAULT_PLAN_CONFIG } });
    expect(await run()).toEqual({ outcome: "no_price" });
    await handle.db.update(workspaceBillingProfiles).set({ automatic: false });
    expect(await run()).toEqual({ outcome: "not_due" });
    expect(await handle.db.select().from(workspaceInvoices)).toEqual([]);
    expect((await profile()).nextPeriodStart).toBe("2027-03-05");
  });
});

describe("recording a payment against a page", () => {
  const call = (url: string, payload: object) =>
    app.inject({ method: "POST", url, headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": randomUUID() }, payload });
  const record = (invoiceId: string, attemptId: string) =>
    call(`/api/v1/platform/workspaces/a/billing/invoices/${invoiceId}/record-payment`, { method: "bank_transfer", reference: "UTR-9", attemptId });

  async function opened() {
    const id = `inv-${randomUUID()}`;
    await handle.db.insert(workspaceInvoices).values({ id, workspaceId: "a", amountCents: PRICE, currency: "USD", status: "open", dueAt: new Date(Date.now() + 86_400_000) });
    const response = await call(`/api/v1/workspace/billing/invoices/${id}/checkout`, { provider: "stripe" });
    expect(response.statusCode, response.body).toBe(201);
    const [attempt] = await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.invoiceId, id));
    return { id, attempt: attempt! };
  }
  const change = (id: string, set: Partial<typeof billingPaymentAttempts.$inferInsert>) =>
    handle.db.update(billingPaymentAttempts).set(set).where(eq(billingPaymentAttempts.id, id));

  it("is refused unless the provider called this invoice's page paid and nothing accounts for it", async () => {
    const first = await opened();
    const second = await opened();
    const refused = async (invoiceId: string, attemptId: string) => {
      const response = await record(invoiceId, attemptId);
      expect([response.statusCode, (response.json() as { code: string }).code]).toEqual([409, "ATTEMPT_NOT_RECORDABLE"]);
    };
    await refused(first.id, first.attempt.id);
    await change(second.attempt.id, { providerPaidSeenAt: new Date() });
    await refused(first.id, second.attempt.id);
    await change(first.attempt.id, { providerPaidSeenAt: new Date(), outcome: "mismatch" });
    await refused(first.id, first.attempt.id);
  });

  it("still checks a late message's amount against the invoice", async () => {
    const { id, attempt } = await opened();
    await change(attempt.id, { providerPaidSeenAt: new Date() });
    const recorded = await record(id, attempt.id);
    expect(recorded.statusCode, recorded.body).toBe(200);
    expect((await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, attempt.id)))[0]).toMatchObject({ outcome: "recorded" });
    await deliver(app, "stripe", {
      id: `evt_${randomUUID()}`,
      type: "checkout.session.completed",
      livemode: false,
      data: { object: { id: attempt.externalId, client_reference_id: attempt.id, payment_intent: "pi_late", amount_total: 1, currency: "usd", payment_status: "paid" } },
    });
    expect((await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, attempt.id)))[0]).toMatchObject({ outcome: "mismatch" });
    // Ids, amounts and the type are all that is kept of a message.
    const kept = await handle.db.select().from(billingWebhookEvents);
    expect(Object.keys(kept.at(-1)!.payload as object).sort()).toEqual(["amountCents", "currency", "externalId", "paymentId"]);
    expect(await handle.db.select().from(auditLogs).where(eq(auditLogs.action, "billing.payment_mismatch"))).not.toEqual([]);
  });
});

describe("a page that must no longer take money", () => {
  const pay = (invoiceId: string) =>
    app.inject({
      method: "POST",
      url: `/api/v1/workspace/billing/invoices/${invoiceId}/checkout`,
      headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": randomUUID() },
      payload: { provider: "stripe" },
    });
  async function opened(over: Partial<typeof workspaceInvoices.$inferInsert> = {}) {
    const id = `inv-${randomUUID()}`;
    await handle.db.insert(workspaceInvoices).values({ id, workspaceId: "a", amountCents: PRICE, currency: "USD", status: "open", dueAt: new Date(Date.now() + 86_400_000), ...over });
    expect((await pay(id)).statusCode).toBe(201);
    const [attempt] = await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.invoiceId, id));
    return { id, attempt: attempt! };
  }

  it("is not handed out again past its time, even when the provider does not answer", async () => {
    const { id, attempt } = await opened();
    await handle.db.update(billingPaymentAttempts).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(billingPaymentAttempts.id, attempt.id));
    fakeProviders.down = true;
    const again = await pay(id);
    expect(again.statusCode, again.body).toBe(503);
  });

  it("is closed before a stale storage order is voided, and a paid one keeps the order", async () => {
    const stale = { kind: "storage" as const, storageGb: 1, createdAt: new Date(Date.now() - 8 * 86_400_000) };
    const paid = await opened(stale);
    const unpaid = await opened(stale);
    fakeProviders.pages.get(paid.attempt.externalId!)!.status = "paid";
    const voided = await voidStaleStorageInvoices(createRepository(handle.db).systemScope("a", "test"), new Date(), testProviders());
    expect(voided).toEqual([unpaid.id]);
    expect(fakeProviders.pages.get(unpaid.attempt.externalId!)).toEqual({ status: "closed" });
  });
});

describe("what the owner is answered", () => {
  const get = async (url: string) => {
    const response = await app.inject({ method: "GET", url: `/api/v1/workspace/billing${url}`, headers: { cookie, "x-workspace-slug": "studio-a" } });
    expect(response.statusCode, response.body).toBe(200);
    return response.body;
  };
  const invoice = async (over: Partial<typeof workspaceInvoices.$inferInsert> = {}) => {
    const id = `inv-${randomUUID()}`;
    await handle.db.insert(workspaceInvoices).values({ id, workspaceId: "a", amountCents: PRICE, currency: "USD", status: "open", dueAt: new Date(Date.now() + 86_400_000), ...over });
    return id;
  };
  const attempt = (invoiceId: string, over: Partial<typeof billingPaymentAttempts.$inferInsert> = {}) =>
    handle.db.insert(billingPaymentAttempts).values({ id: randomUUID(), workspaceId: "a", invoiceId, provider: "stripe", amountCents: PRICE, currency: "USD", status: "abandoned", ...over });

  it("holds nothing of the platform's notes, the recorder's or the provider's", async () => {
    const paid = await invoice({ status: "paid", paidAt: new Date(), paymentMethod: "bank_transfer", paymentReference: "SECRET-REFERENCE", voidReason: "SECRET-REASON" });
    await attempt(paid, { resolutionNote: "SECRET-NOTE", failureCode: "SECRET-CODE", externalId: "SECRET-PAGE", url: "https://SECRET-URL.test", externalPaymentId: "SECRET-PAYMENT", outcome: "duplicate", status: "succeeded" });
    for (const url of ["", "/invoices", `/invoices/${paid}`]) expect(await get(url)).not.toContain("SECRET");
  });

  it("is read with the same number of queries for one row and for fifty", async () => {
    const id = await invoice();
    const lines = (from: number, to: number) =>
      handle.db.insert(workspaceInvoiceLines).values(
        Array.from({ length: to - from }, (_, index) => ({ id: randomUUID(), workspaceId: "a", invoiceId: id, position: from + index, kind: "plan" as const, description: "Line", quantity: 1, amountCents: 1 })),
      );
    await lines(0, 1);
    const one = await queriesOf(() => get(`/invoices/${id}`));
    expect(one).toBeGreaterThan(0);
    await lines(1, 50);
    expect(await queriesOf(() => get(`/invoices/${id}`))).toBe(one);

    const attention = () => app.inject({ method: "GET", url: "/api/v1/platform/billing/attention?limit=50", headers: { cookie } });
    await attempt(id, { outcome: "mismatch", status: "succeeded" });
    const single = await queriesOf(async () => expect((await attention()).statusCode).toBe(200));
    for (let index = 0; index < 49; index++) await attempt(id, { outcome: "mismatch", status: "succeeded" });
    expect(await queriesOf(attention)).toBe(single);
  });

  it("a payment writes nothing in the editors' ledger", async () => {
    const before = await handle.db.select().from(editorLedgerEntries);
    const id = await invoice();
    await app.inject({ method: "POST", url: `/api/v1/workspace/billing/invoices/${id}/checkout`, headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": randomUUID() }, payload: { provider: "stripe" } });
    const [open] = await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.invoiceId, id));
    await deliver(app, "stripe", {
      id: `evt_${randomUUID()}`,
      type: "checkout.session.completed",
      livemode: false,
      data: { object: { id: open!.externalId, client_reference_id: open!.id, payment_intent: "pi_ledger", amount_total: PRICE, currency: "usd", payment_status: "paid" } },
    });
    expect((await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, id)))[0]!.status).toBe("paid");
    expect(await handle.db.select().from(editorLedgerEntries)).toEqual(before);
  });
});
