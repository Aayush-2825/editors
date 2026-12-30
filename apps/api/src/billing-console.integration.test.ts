/**
 * The platform admin's side of automatic billing, the daily question to the
 * providers, and the library sizes a bill is worked out from
 * (BILLING-AUTOMATION-PLAN §2.3, §4.4, §5.4, §7).
 */
import { randomUUID } from "node:crypto";
import { checkPaymentPages } from "@repo/commands";
import {
  auditLogs,
  billingPaymentAttempts,
  createRepository,
  DEFAULT_PLAN_CONFIG,
  eq,
  storageUsageSnapshots,
  users,
  workspaceBillingProfiles,
  workspaceInvoiceLines,
  workspaceInvoices,
  workspaceResources,
  workspaces,
} from "@repo/db/testing";
import { createFakeStorage } from "@repo/storage/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { deliver, fakeProviders, testProviders } from "../test/providers.js";

const storage = createFakeStorage();

beforeAll(async () => {
  await startHarnessWith(undefined, storage);
}, 60_000);
afterAll(stopHarness);

const PRICE = 9900;
const platformAdmin = (isPlatformAdmin: boolean) => handle.db.update(users).set({ isPlatformAdmin }).where(eq(users.email, "maya@starship.test"));
const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) => handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));
const workspace = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!;

beforeEach(async () => {
  fakeProviders.reset();
  await platformAdmin(true);
  await handle.db.delete(workspaceBillingProfiles);
  await handle.db.delete(workspaceInvoices);
  await setWorkspace({
    status: "active",
    lockSource: null,
    setupFeeStatus: "pending",
    planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: PRICE, currency: "USD", setupFeeCents: 25_000 },
  });
});

const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: object, key: string = randomUUID()) =>
  app.inject({ method, url, headers: { cookie, "x-workspace-slug": "studio-a", "idempotency-key": key }, ...(payload ? { payload } : {}) });
const platform = (method: "GET" | "POST" | "PATCH", path: string, payload?: object, key?: string) =>
  call(method, `/api/v1/platform/workspaces/a${path}`, payload, key);

const answer = (response: { statusCode: number; json: () => { code?: string } }) => [response.statusCode, response.json().code];

async function invoice(over: Partial<typeof workspaceInvoices.$inferInsert> = {}): Promise<string> {
  const id = `inv-${randomUUID()}`;
  await handle.db
    .insert(workspaceInvoices)
    .values({ id, workspaceId: "a", amountCents: PRICE, currency: "USD", status: "open", dueAt: new Date(Date.now() + 86_400_000), ...over });
  return id;
}

async function opened(over: Partial<typeof workspaceInvoices.$inferInsert> = {}) {
  const id = await invoice(over);
  const response = await call("POST", `/api/v1/workspace/billing/invoices/${id}/checkout`, { provider: "stripe" });
  expect(response.statusCode, response.body).toBe(201);
  const [attempt] = await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.invoiceId, id));
  return { id, attempt: attempt! };
}

const attemptRow = async (id: string) => (await handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.id, id)))[0]!;
const paidEvent = (attempt: typeof billingPaymentAttempts.$inferSelect, amount = attempt.amountCents) => ({
  id: `evt_${randomUUID()}`,
  type: "checkout.session.completed",
  livemode: false,
  data: { object: { id: attempt.externalId, client_reference_id: attempt.id, payment_intent: "pi_1", amount_total: amount, currency: "usd", payment_status: "paid" } },
});

describe("turning automation on", () => {
  const automation = (payload: object) => platform("PATCH", "/billing/automation", payload);

  it("previews the invoice without writing anything", async () => {
    expect(answer(await platform("GET", "/billing/preview"))).toEqual([400, "PERIOD_DAY_REQUIRED"]);
    const preview = await platform("GET", "/billing/preview?periodDay=5");
    expect(preview.json()).toMatchObject({ periodDay: 5, invoice: { amountCents: PRICE, currency: "USD" } });
    expect(await handle.db.select().from(workspaceInvoices)).toEqual([]);
    expect(await handle.db.select().from(workspaceBillingProfiles)).toEqual([]);
  });

  it("fixes the day once, refuses a stale change, and is audited", async () => {
    expect(answer(await automation({ automatic: true, expectedRowVersion: 0 }))).toEqual([400, "PERIOD_DAY_REQUIRED"]);
    const on = await automation({ automatic: true, periodDay: 5, taxRateBp: 1800, expectedRowVersion: 0 });
    expect(on.json()).toMatchObject({ profile: { automatic: true, periodDay: 5, taxRateBp: 1800, rowVersion: 1, nextPeriodStart: expect.stringMatching(/-05$/) } });
    expect(answer(await automation({ automatic: false, expectedRowVersion: 0 }))).toEqual([409, "STALE_RESOURCE"]);
    expect(answer(await automation({ automatic: true, periodDay: 6, expectedRowVersion: 1 }))).toEqual([409, "PERIOD_DAY_FIXED"]);
    const off = await automation({ automatic: false, expectedRowVersion: 1 });
    expect(off.json()).toMatchObject({ profile: { automatic: false, periodDay: 5 } });
    const rows = await handle.db.select().from(auditLogs).where(eq(auditLogs.action, "billing.automation_changed"));
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });

  it("is for platform admins only", async () => {
    await platformAdmin(false);
    for (const response of [
      await platform("GET", "/billing/preview?periodDay=5"),
      await automation({ automatic: true, periodDay: 5, expectedRowVersion: 0 }),
      await platform("POST", "/billing/setup-invoice"),
      await platform("POST", "/billing/attempts/any/resolve", { note: "x" }),
      await call("GET", "/api/v1/platform/billing/attention"),
    ]) {
      expect(response.statusCode, response.body).toBe(403);
    }
    expect(await handle.db.select().from(workspaceBillingProfiles)).toEqual([]);
  });
});

describe("prices", () => {
  it("are set by the settings, audited, and leave the setup fee's status alone", async () => {
    const response = await platform("PATCH", "/settings", { overagePricePerGbCents: 12, setupFeeCents: 500, overageEnabled: true });
    expect(response.statusCode, response.body).toBe(200);
    expect((await workspace()).planConfig).toMatchObject({ overagePricePerGbCents: 12, setupFeeCents: 500, overageEnabled: true, priceCents: PRICE });
    expect(await handle.db.select().from(auditLogs).where(eq(auditLogs.action, "billing.prices_changed"))).not.toEqual([]);
    expect((await platform("PATCH", "/settings", { priceCents: 100, currency: "EUR" })).statusCode).toBe(400);
  });
});

describe("the setup fee", () => {
  const issue = (key?: string) => platform("POST", "/billing/setup-invoice", undefined, key);
  const fee = async (status: "paid" | "waived") =>
    platform("POST", "/setup-fee", { status, expectedRowVersion: (await workspace()).rowVersion });

  it("is invoiced once, and recorded nowhere else while that invoice is open", async () => {
    const key = randomUUID();
    const first = await issue(key);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ invoice: { kind: "setup", amountCents: 25_000, number: expect.stringMatching(/^INV-/) } });
    expect((await issue(key)).json()).toEqual(first.json());
    expect(answer(await issue())).toEqual([409, "SETUP_FEE_INVOICED"]);
    expect(answer(await fee("waived"))).toEqual([409, "SETUP_FEE_INVOICED"]);
    expect(await handle.db.select().from(workspaceInvoiceLines)).toMatchObject([{ kind: "setup", amountCents: 25_000 }]);
  });

  it("is paid when its invoice is, and then not invoiced again", async () => {
    const id = (await issue()).json().invoice.id as string;
    const recorded = await platform("POST", `/billing/invoices/${id}/record-payment`, { method: "bank_transfer", reference: "UTR-1" });
    expect(recorded.statusCode, recorded.body).toBe(200);
    expect((await workspace()).setupFeeStatus).toBe("paid");
    expect(answer(await issue())).toEqual([409, "SETUP_FEE_SETTLED"]);
  });

  it("needs an amount", async () => {
    await setWorkspace({ planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: PRICE } });
    expect(answer(await issue())).toEqual([409, "SETUP_FEE_PRICE_NOT_SET"]);
  });
});

describe("payments that need a person", () => {
  const attention = async () => (await call("GET", "/api/v1/platform/billing/attention?limit=1")).json() as { items: { id: string }[]; nextCursor: string | null };

  it("are listed page by page without a page address, and leave with a note", async () => {
    const first = await opened();
    await deliver(app, "stripe", paidEvent(first.attempt, 1));
    const second = await opened();
    await deliver(app, "stripe", paidEvent(second.attempt, 1));

    const page = await attention();
    expect(page.items.map((item) => item.id)).toEqual([second.attempt.id]);
    const next = await call("GET", `/api/v1/platform/billing/attention?limit=1&cursor=${page.nextCursor}`);
    expect(next.json()).toMatchObject({ items: [{ id: first.attempt.id }], nextCursor: null });
    const console = await platform("GET", "/billing");
    expect(console.body + next.body).not.toContain("checkout.stripe.test");

    const resolve = (id: string) => platform("POST", `/billing/attempts/${id}/resolve`, { note: "refunded at Stripe" });
    expect((await resolve(second.attempt.id)).statusCode).toBe(200);
    expect(await attemptRow(second.attempt.id)).toMatchObject({ outcome: "mismatch", status: "succeeded", resolutionNote: "refunded at Stripe" });
    expect(answer(await resolve(second.attempt.id))).toEqual([409, "ATTEMPT_NOT_RESOLVABLE"]);
    expect((await attention()).items.map((item) => item.id)).toEqual([first.attempt.id]);
  });

  it("an open page that needs none is refused, and another workspace's is not found", async () => {
    const { attempt } = await opened();
    expect(answer(await platform("POST", `/billing/attempts/${attempt.id}/resolve`, { note: "x" }))).toEqual([409, "ATTEMPT_NOT_RESOLVABLE"]);
    const elsewhere = await call("POST", `/api/v1/platform/workspaces/b/billing/attempts/${attempt.id}/resolve`, { note: "x" });
    expect(elsewhere.statusCode).toBe(404);
  });
});

describe("the daily question to the providers", () => {
  const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);
  const check = (now: Date) => checkPaymentPages(createRepository(handle.db).systemScope("a", "test"), testProviders(), now);

  it("lists what the provider calls paid and never pays it", async () => {
    const { id, attempt } = await opened();
    fakeProviders.pages.get(attempt.externalId!)!.status = "paid";
    // Not an hour old yet.
    expect(await check(new Date())).toEqual({ seenPaid: [] });
    expect(await check(later(2))).toEqual({ seenPaid: [attempt.id] });
    expect(await check(later(2))).toEqual({ seenPaid: [] });
    expect((await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, id)))[0]).toMatchObject({ status: "open", paidAt: null });
    expect((await attemptRow(attempt.id)).providerPaidSeenAt).not.toBeNull();
    const seen = await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, id));
    expect(seen.filter((row) => row.action === "billing.paid_at_provider_seen")).toHaveLength(1);
  });

  it("expires a page past its time, and keeps one the provider does not answer for", async () => {
    const { attempt } = await opened();
    fakeProviders.down = true;
    await check(later(2));
    expect((await attemptRow(attempt.id)).status).toBe("open");
    await check(later(25));
    expect((await attemptRow(attempt.id)).status).toBe("expired");
  });

  it("closes a page left open for a voided invoice", async () => {
    const { id, attempt } = await opened();
    await handle.db.update(workspaceInvoices).set({ status: "void", voidedAt: new Date() }).where(eq(workspaceInvoices.id, id));
    await check(new Date());
    expect((await attemptRow(attempt.id)).status).toBe("abandoned");
    expect(fakeProviders.pages.get(attempt.externalId!)).toEqual({ status: "closed" });
  });
});

describe("a library item's size", () => {
  const own = "workspaces/a/uploads/lib/luts.zip";
  const add = async (url: string) => {
    const response = await call("POST", "/api/v1/workspace/library", { title: "LUTs", fileName: "luts.zip", url, sizeBytes: 999_999 });
    expect(response.statusCode, response.body).toBe(201);
    const { id } = (response.json() as { resource: { id: string } }).resource;
    return (await handle.db.select().from(workspaceResources).where(eq(workspaceResources.id, id)))[0]!.sizeBytes;
  };

  it("is what storage reports for our own object, and 0 for anything else", async () => {
    storage.finalize(own, { contentLength: 4321 });
    storage.finalize("workspaces/b/uploads/lib/theirs.zip", { contentLength: 77 });
    expect(await add(own)).toBe(4321);
    expect(await add(`https://storage.test/test/${own}?X-Amz-Signature=abc`)).toBe(4321);
    expect(await add("workspaces/b/uploads/lib/theirs.zip")).toBe(0);
    expect(await add("workspaces/a/uploads/lib/../../../b/uploads/lib/theirs.zip")).toBe(0);
    expect(await add("workspaces/a/uploads/lib/missing.zip")).toBe(0);
    expect(await add("https://files.example.test/luts.zip")).toBe(0);
  });
});

describe("GET /workspace/billing", () => {
  it("holds exactly these fields, and nothing of the platform's", async () => {
    await invoice();
    await handle.db.insert(storageUsageSnapshots).values({ id: "snap-1", workspaceId: "a", billedBytes: 1, previewBytes: 0, egressBytes: 0, snapshotDate: "2026-01-01", quotaBytes: 5, overageEnabled: true });
    const body = (await call("GET", "/api/v1/workspace/billing")).json() as { invoices: object[]; snapshots: object[]; profile: object };
    expect(Object.keys(body).sort()).toEqual(
      ["_perm", "billedBytes", "deletedBytes", "invoices", "nextInvoiceDate", "planConfig", "previewBytes", "profile", "providers", "quotaState", "snapshots", "workspaceStatus"],
    );
    expect(Object.keys(body.snapshots[0]!).sort()).toEqual(["billedBytes", "createdAt", "egressBytes", "id", "previewBytes", "quotaBytes", "snapshotDate", "workspaceId"]);
    expect(Object.keys(body.profile).sort()).toEqual(["address", "country", "legalName", "rowVersion", "taxNumber"]);
    expect(Object.keys(body.invoices[0]!).sort()).toEqual(
      ["amountCents", "createdAt", "currency", "dueAt", "externalId", "graceUntil", "id", "kind", "number", "paidAt", "paymentMethod", "periodEnd", "periodStart", "provider", "status", "storageGb", "workspaceId"],
    );
  });
});
