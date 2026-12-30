/**
 * Pay and the provider webhooks (BILLING-AUTOMATION-PLAN §5, §6): every message
 * here is a signed fixture and no call leaves the process. States only move
 * forward, so each pair of messages is delivered in both orders.
 */
import { randomUUID } from "node:crypto";
import {
  auditLogs,
  billingPaymentAttempts,
  billingReceipts,
  billingWebhookEvents,
  DEFAULT_PLAN_CONFIG,
  eq,
  workspaceInvoices,
  workspaces,
} from "@repo/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app, cookie, handle, startHarness, stopHarness } from "../test/fixtures.js";
import { deliver, fakeProviders, RAZORPAY_WEBHOOK_SECRET } from "../test/providers.js";

beforeAll(startHarness, 60_000);
afterAll(stopHarness);

const PRICE = 9900;

const setWorkspace = (set: Partial<typeof workspaces.$inferInsert>) => handle.db.update(workspaces).set(set).where(eq(workspaces.id, "a"));

beforeEach(async () => {
  fakeProviders.reset();
  // Nothing is owed and nothing is locked at the start of a test.
  await handle.db.update(workspaceInvoices).set({ status: "void", voidedAt: new Date() }).where(eq(workspaceInvoices.workspaceId, "a"));
  await setWorkspace({ status: "active", lockSource: null, planConfig: { ...DEFAULT_PLAN_CONFIG, priceCents: PRICE, currency: "USD" } });
});

async function invoice(over: Partial<typeof workspaceInvoices.$inferInsert> = {}): Promise<string> {
  const id = `inv-${randomUUID()}`;
  await handle.db
    .insert(workspaceInvoices)
    .values({ id, workspaceId: "a", amountCents: PRICE, currency: "USD", status: "open", dueAt: new Date(Date.now() + 86_400_000), ...over });
  return id;
}

const request = (method: "GET" | "POST" | "PATCH", url: string, payload?: object, key: string | null = randomUUID()) =>
  app.inject({
    method,
    url: `/api/v1/workspace/billing${url}`,
    headers: { cookie, "x-workspace-slug": "studio-a", ...(key ? { "idempotency-key": key } : {}) },
    ...(payload ? { payload } : {}),
  });

const checkout = (invoiceId: string, provider: "stripe" | "razorpay" = "stripe", key?: string) =>
  request("POST", `/invoices/${invoiceId}/checkout`, { provider }, key);

const row = async (id: string) => (await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, id)))[0]!;
const attempts = (invoiceId: string) => handle.db.select().from(billingPaymentAttempts).where(eq(billingPaymentAttempts.invoiceId, invoiceId));
const receipts = (invoiceId: string) => handle.db.select().from(billingReceipts).where(eq(billingReceipts.invoiceId, invoiceId));
const workspace = async () => (await handle.db.select().from(workspaces).where(eq(workspaces.id, "a")))[0]!;
const audits = async (invoiceId: string) =>
  (await handle.db.select().from(auditLogs).where(eq(auditLogs.targetId, invoiceId))).map((entry) => entry.action).sort();

/** An invoice with a payment page open for it. */
async function opened(over: Partial<typeof workspaceInvoices.$inferInsert> = {}, provider: "stripe" | "razorpay" = "stripe") {
  const id = await invoice(over);
  const response = await checkout(id, provider);
  expect(response.statusCode, response.body).toBe(201);
  const [attempt] = await attempts(id);
  return { id, attempt: attempt! };
}

type Attempt = typeof billingPaymentAttempts.$inferSelect;
const stripeEvent = (type: string, attempt: Attempt, data: Record<string, unknown> = {}, eventId = `evt_${randomUUID()}`) => ({
  id: eventId,
  type,
  livemode: false,
  data: {
    object: {
      id: attempt.externalId,
      client_reference_id: attempt.id,
      payment_intent: "pi_first",
      amount_total: attempt.amountCents,
      currency: attempt.currency.toLowerCase(),
      payment_status: "paid",
      customer_details: { email: "payer@example.test" },
      ...data,
    },
  },
});
const paid = (attempt: Attempt, data?: Record<string, unknown>, eventId?: string) => stripeEvent("checkout.session.completed", attempt, data, eventId);
const expired = (attempt: Attempt) => stripeEvent("checkout.session.expired", attempt, { payment_status: "unpaid" });
const failed = (attempt: Attempt) =>
  stripeEvent("payment_intent.payment_failed", attempt, { id: "pi_declined", metadata: { attempt_id: attempt.id }, last_payment_error: { code: "card_declined" } });

const ok = async (response: Promise<{ statusCode: number; body: string; json: () => unknown }>) => {
  const answer = await response;
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json() as { ok: boolean; deduplicated?: boolean; applied?: boolean };
};

describe("signatures", () => {
  async function refused(response: Promise<{ statusCode: number; json: () => unknown }>, invoiceId: string) {
    const answer = await response;
    expect(answer.statusCode).toBe(401);
    expect(answer.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
    expect((await row(invoiceId)).status).toBe("open");
    expect((await attempts(invoiceId))[0]!.status).toBe("open");
  }

  it.each(["stripe", "razorpay"] as const)("refuses %s with another secret or other bytes, and claims nothing", async (provider) => {
    const { id, attempt } = await opened(provider === "razorpay" ? { currency: "INR" } : {}, provider);
    const event = paid(attempt);
    const claims = async () => (await handle.db.select().from(billingWebhookEvents).where(eq(billingWebhookEvents.attemptId, attempt.id))).length;
    await refused(deliver(app, provider, event, { secret: "not-the-secret" }), id);
    await refused(deliver(app, provider, event, { body: `${JSON.stringify(event)} ` }), id);
    // Unsigned bytes are not even read as JSON.
    await refused(deliver(app, provider, event, { secret: "not-the-secret", body: "{" }), id);
    expect(await claims()).toBe(0);
  });

  it("refuses a Stripe signature older than five minutes", async () => {
    const { id, attempt } = await opened();
    await refused(deliver(app, "stripe", paid(attempt), { timestamp: Math.floor(Date.now() / 1000) - 301 }), id);
    expect(await ok(deliver(app, "stripe", paid(attempt)))).toMatchObject({ applied: true });
  });

  it("does not take one provider's signature on the other's address", async () => {
    const { id, attempt } = await opened();
    const response = app.inject({
      method: "POST",
      url: "/api/v1/webhooks/billing/razorpay",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=00" },
      payload: JSON.stringify(paid(attempt)),
    });
    await refused(response, id);
    expect(RAZORPAY_WEBHOOK_SECRET).not.toBe("");
  });
});

describe("a paid message", () => {
  it("pays the invoice once, with one receipt, and keeps nothing about the payer", async () => {
    const { id, attempt } = await opened();
    const event = paid(attempt);
    expect(await ok(deliver(app, "stripe", event))).toEqual({ ok: true, deduplicated: false, applied: true });
    expect(await ok(deliver(app, "stripe", event))).toEqual({ ok: true, deduplicated: true });
    // The same payment under another event, as Stripe's second paid event is.
    expect(await ok(deliver(app, "stripe", stripeEvent("checkout.session.async_payment_succeeded", attempt)))).toMatchObject({ applied: false });
    expect(await row(id)).toMatchObject({ status: "paid", paymentMethod: "provider" });
    expect((await attempts(id))[0]).toMatchObject({ status: "succeeded", outcome: "applied", externalPaymentId: "pi_first" });
    expect(await receipts(id)).toHaveLength(1);
    expect(await audits(id)).toEqual(["billing.invoice_paid"]);
    const claims = await handle.db.select().from(billingWebhookEvents).where(eq(billingWebhookEvents.attemptId, attempt.id));
    expect(JSON.stringify(claims)).not.toContain("payer@example.test");
  });

  it("delivered many times at once pays once", async () => {
    const { id, attempt } = await opened();
    const event = paid(attempt);
    const answers = await Promise.all(Array.from({ length: 5 }, () => ok(deliver(app, "stripe", event))));
    expect(answers.filter((answer) => answer.applied)).toHaveLength(1);
    expect(await receipts(id)).toHaveLength(1);
  });

  it.each([
    ["another amount", { amount_total: 1 }],
    ["another currency", { currency: "inr" }],
  ])("with %s pays nothing and is listed", async (_name, data) => {
    const { id, attempt } = await opened();
    expect(await ok(deliver(app, "stripe", paid(attempt, data)))).toMatchObject({ applied: false });
    expect(await row(id)).toMatchObject({ status: "open", paidAt: null });
    expect((await attempts(id))[0]).toMatchObject({ status: "succeeded", outcome: "mismatch" });
    expect(await receipts(id)).toEqual([]);
    expect(await audits(id)).toEqual(["billing.payment_mismatch"]);
  });

  it("a second payment on one page is listed as a duplicate", async () => {
    const { id, attempt } = await opened();
    await ok(deliver(app, "stripe", paid(attempt)));
    await ok(deliver(app, "stripe", paid(attempt, { payment_intent: "pi_second" })));
    expect((await attempts(id))[0]).toMatchObject({ outcome: "duplicate", resolvedAt: null });
    expect(await receipts(id)).toHaveLength(1);
    expect(await audits(id)).toEqual(["billing.invoice_paid", "billing.payment_duplicate"]);
  });

  it("through two pages of one invoice pays it once and lists the second", async () => {
    const { id, attempt: first } = await opened({ kind: "storage", storageGb: 1 });
    await ok(deliver(app, "stripe", expired(first)));
    expect((await checkout(id)).statusCode).toBe(201);
    const second = (await attempts(id)).find((attempt) => attempt.id !== first.id)!;
    const quota = async () => (await workspace()).planConfig!.storageQuotaBytes;
    const before = await quota();
    await ok(deliver(app, "stripe", paid(second, { payment_intent: "pi_second" })));
    const paidAt = (await row(id)).paidAt;
    // The first page's money comes late.
    expect(await ok(deliver(app, "stripe", paid(first)))).toMatchObject({ applied: false });
    expect((await row(id)).paidAt).toEqual(paidAt);
    expect((await quota()) - before).toBe(1_000_000_000);
    expect((await attempts(id)).find((attempt) => attempt.id === first.id)).toMatchObject({ status: "succeeded", outcome: "duplicate" });
    expect(await receipts(id)).toHaveLength(1);
  });

  it("a later payment on a page whose money did not match stays listed as a mismatch", async () => {
    const { id, attempt } = await opened();
    await ok(deliver(app, "stripe", paid(attempt, { amount_total: 1 })));
    await handle.db.update(billingPaymentAttempts).set({ resolvedAt: new Date(), resolutionNote: "looked at" }).where(eq(billingPaymentAttempts.id, attempt.id));
    expect(await ok(deliver(app, "stripe", paid(attempt, { payment_intent: "pi_second" })))).toMatchObject({ applied: false });
    expect((await attempts(id))[0]).toMatchObject({ outcome: "mismatch", resolvedAt: null, resolutionNote: null });
    expect((await row(id)).status).toBe("open");
    expect(await audits(id)).toEqual(["billing.payment_duplicate", "billing.payment_mismatch"]);
  });

  it("is honoured for a voided invoice", async () => {
    const { id, attempt } = await opened();
    await handle.db.update(workspaceInvoices).set({ status: "void", voidedAt: new Date() }).where(eq(workspaceInvoices.id, id));
    await ok(deliver(app, "stripe", paid(attempt)));
    expect((await row(id)).status).toBe("paid");
  });

  it("about no payment of ours is answered 200 and changes nothing", async () => {
    const { id, attempt } = await opened();
    const stranger = { ...attempt, id: "someone-else", externalId: "cs_someone_else" };
    expect(await ok(deliver(app, "stripe", paid(stranger, { payment_intent: "pi_stranger" })))).toEqual({ ok: true });
    expect((await row(id)).status).toBe("open");
  });

  it("through Razorpay pays an INR invoice from its raw bytes", async () => {
    const { id, attempt } = await opened({ currency: "INR" }, "razorpay");
    const event = {
      event: "payment_link.paid",
      payload: {
        payment_link: { entity: { id: attempt.externalId, reference_id: attempt.id, amount_paid: PRICE, currency: "INR" } },
        payment: { entity: { id: "pay_1", email: "payer@example.test", contact: "+910000000000" } },
      },
    };
    expect(await ok(deliver(app, "razorpay", event))).toMatchObject({ applied: true });
    expect(await ok(deliver(app, "razorpay", event))).toMatchObject({ deduplicated: true });
    expect((await row(id)).status).toBe("paid");
    expect(await receipts(id)).toHaveLength(1);
  });
});

describe("messages in either order", () => {
  it.each([
    ["expired", expired],
    ["failed", failed],
  ])("paid and %s end paid", async (_name, other) => {
    for (const paidFirst of [true, false]) {
      const { id, attempt } = await opened();
      const messages = [paid(attempt), other(attempt)];
      for (const message of paidFirst ? messages : messages.reverse()) await ok(deliver(app, "stripe", message));
      expect((await row(id)).status, `paid first: ${paidFirst}`).toBe("paid");
      expect((await attempts(id))[0], `paid first: ${paidFirst}`).toMatchObject({ status: "succeeded", outcome: "applied", failureCode: null });
      expect(await receipts(id)).toHaveLength(1);
    }
  });

  it("a refused card leaves the invoice and the workspace as they were", async () => {
    const { id, attempt } = await opened({ dueAt: new Date(Date.now() - 86_400_000) });
    await ok(deliver(app, "stripe", failed(attempt)));
    expect((await row(id)).status).toBe("open");
    expect((await workspace()).status).toBe("active");
    expect((await attempts(id))[0]).toMatchObject({ status: "open", failureCode: "card_declined" });
  });

  it.each(["charge.refunded", "charge.dispute.created"])("%s is only written down, before or after the payment", async (type) => {
    for (const paidFirst of [true, false]) {
      const { id, attempt } = await opened();
      const reversal = stripeEvent(type, attempt, { id: "ch_1", metadata: { attempt_id: attempt.id }, amount_refunded: PRICE, amount: PRICE });
      const messages = [paid(attempt), reversal];
      for (const message of paidFirst ? messages : messages.reverse()) await ok(deliver(app, "stripe", message));
      expect((await row(id)).status).toBe("paid");
      expect(await audits(id)).toEqual(["billing.invoice_paid", "billing.payment_reversed"]);
    }
  });
});

describe("locks", () => {
  it("a payment lifts the overdue lock when nothing else is owed", async () => {
    const { attempt } = await opened({ status: "overdue" });
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    await ok(deliver(app, "stripe", paid(attempt)));
    expect(await workspace()).toMatchObject({ status: "active", lockSource: null });
  });

  it("a payment never lifts an admin's lock, however it is delivered", async () => {
    const { id, attempt } = await opened({ status: "overdue" });
    await setWorkspace({ status: "read_only", lockSource: "admin" });
    const event = paid(attempt);
    await Promise.all([ok(deliver(app, "stripe", event)), ok(deliver(app, "stripe", event))]);
    await ok(deliver(app, "stripe", event));
    expect((await row(id)).status).toBe("paid");
    expect(await workspace()).toMatchObject({ status: "read_only", lockSource: "admin" });
  });
});

// The admin and the payment both queue on the workspace's row.
describe("an admin lock and a payment at once", () => {
  it.each(["admin first", "payment first"])("leaves the lock: %s", async (order) => {
    const { id, attempt } = await opened({ status: "overdue" });
    await setWorkspace({ status: "read_only", lockSource: "overdue" });
    const lockByAdmin = () => setWorkspace({ status: "read_only", lockSource: "admin" });
    if (order === "payment first") {
      await ok(deliver(app, "stripe", paid(attempt)));
      await lockByAdmin();
    } else {
      let payment!: Promise<unknown>;
      await handle.db.transaction(async (tx) => {
        await tx.update(workspaces).set({ status: "read_only", lockSource: "admin" }).where(eq(workspaces.id, "a"));
        payment = ok(deliver(app, "stripe", paid(attempt)));
        // The delivery is waiting on the row this transaction holds.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect((await row(id)).status).toBe("overdue");
      });
      await payment;
    }
    expect((await row(id)).status).toBe("paid");
    expect(await workspace()).toMatchObject({ status: "read_only", lockSource: "admin" });
  });
});

describe("pressing Pay", () => {
  it("sends the provider the invoice's own amount, whatever the client says", async () => {
    const id = await invoice({ amountCents: 12_345 });
    const response = await request("POST", `/invoices/${id}/checkout`, { provider: "stripe", amountCents: 1, currency: "INR" });
    expect(response.statusCode, response.body).toBe(201);
    const sent = new URLSearchParams(fakeProviders.calls[0]!.body);
    expect(sent.get("line_items[0][price_data][unit_amount]")).toBe("12345");
    expect(sent.get("line_items[0][price_data][currency]")).toBe("usd");
    expect((await attempts(id))[0]).toMatchObject({ amountCents: 12_345, currency: "USD", status: "open" });
    expect(response.body).not.toContain("sk_test_");
  });

  it("twice, one after the other or at once, makes one page", async () => {
    const id = await invoice();
    const answers = await Promise.all([checkout(id), checkout(id)]);
    expect(answers.map((answer) => answer.statusCode), answers.map((a) => a.body).join()).toEqual([201, 201]);
    const again = await checkout(id);
    expect(again.json()).toEqual(answers[0]!.json());
    expect(await attempts(id)).toHaveLength(1);
    expect(fakeProviders.pages.size).toBe(1);
  });

  it("while the provider does not answer is 503, and the next press carries on with the same reference", async () => {
    const id = await invoice();
    fakeProviders.down = true;
    const response = await checkout(id);
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toMatchObject({ code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    const [first] = await attempts(id);
    expect(first!.status).toBe("creating");
    fakeProviders.down = false;
    expect((await checkout(id)).statusCode).toBe(201);
    expect(await attempts(id)).toHaveLength(1);
    expect(fakeProviders.calls.at(-1)!.headers["idempotency-key"]).toBe(first!.id);
  });

  it("closes the page it made when the invoice was paid meanwhile", async () => {
    const id = await invoice();
    fakeProviders.whileCreating = async () => {
      await handle.db.update(workspaceInvoices).set({ status: "paid", paidAt: new Date(), paymentMethod: "cash" }).where(eq(workspaceInvoices.id, id));
    };
    const response = await checkout(id);
    expect(response.statusCode, response.body).toBe(409);
    expect([...fakeProviders.pages.values()]).toEqual([{ status: "closed" }]);
    expect((await attempts(id))[0]!.status).toBe("abandoned");
  });

  it("with the other provider, after the first page was paid, is 409 and opens nothing", async () => {
    const { id, attempt } = await opened({ currency: "INR" }, "razorpay");
    fakeProviders.pages.get(attempt.externalId!)!.status = "paid";
    // The currency has moved since: the earlier page is at another provider.
    await handle.db.update(workspaceInvoices).set({ currency: "USD" }).where(eq(workspaceInvoices.id, id));
    const response = await checkout(id, "stripe");
    expect(response.json()).toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
    expect((await attempts(id))[0]!.providerPaidSeenAt).not.toBeNull();
    // Seeing it paid at the provider never pays: only the signed message does.
    expect((await row(id)).status).toBe("open");
  });

  it.each([
    ["paid", 409, "INVOICE_NOT_PAYABLE"],
    ["void", 409, "INVOICE_NOT_PAYABLE"],
  ] as const)("on a %s invoice is %i", async (status, code, error) => {
    const id = await invoice({ status, ...(status === "void" ? { voidedAt: new Date() } : { paidAt: new Date() }) });
    const response = await checkout(id);
    expect(response.statusCode, response.body).toBe(code);
    expect(response.json()).toMatchObject({ code: error });
    expect(fakeProviders.calls).toEqual([]);
  });

  it("with a provider that cannot take the invoice is 422 and leaves the open page open", async () => {
    const { id, attempt } = await opened();
    const response = await checkout(id, "razorpay");
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({ code: "PROVIDER_NOT_AVAILABLE" });
    expect((await attempts(id)).map((one) => one.status)).toEqual(["open"]);
    expect(fakeProviders.pages.get(attempt.externalId!)).toEqual({ status: "open" });
    expect((await checkout(id)).json()).toMatchObject({ url: attempt.url });
  });

  it("with the wrong provider for the currency is 422", async () => {
    const response = await checkout(await invoice(), "razorpay");
    expect(response.json()).toMatchObject({ code: "PROVIDER_NOT_AVAILABLE" });
    expect(fakeProviders.calls).toEqual([]);
  });

  it("on another workspace's invoice is 404", async () => {
    expect((await checkout("invoice-b")).statusCode).toBe(404);
    expect(fakeProviders.calls).toEqual([]);
  });
});

describe("an invoice waiting for its message", () => {
  const shown = async (id: string) => {
    const list = (await request("GET", "/invoices", undefined, null)).json() as { invoices: { id: string; isConfirming: boolean }[] };
    const detail = (await request("GET", `/invoices/${id}`, undefined, null)).json() as { lastPayment: string | null };
    return [list.invoices.find((item) => item.id === id)?.isConfirming, detail.lastPayment];
  };
  const change = (attempt: Attempt, set: Partial<typeof billingPaymentAttempts.$inferInsert>) =>
    handle.db.update(billingPaymentAttempts).set(set).where(eq(billingPaymentAttempts.id, attempt.id));

  it("is one the provider called paid, and no other can be paid into twice", async () => {
    const { id, attempt } = await opened();
    const other = await invoice();
    await change(attempt, { providerPaidSeenAt: new Date() });
    expect(await shown(id)).toEqual([true, "confirming"]);
    expect(await shown(other)).toEqual([false, null]);
    expect((await checkout(id)).statusCode).toBe(409);
    expect((await checkout(other)).statusCode).toBe(201);
  });

  it("is not one whose page ran out unpaid, which gets a new page", async () => {
    const { id, attempt } = await opened();
    await change(attempt, { expiresAt: new Date(Date.now() - 1000) });
    expect(await shown(id)).toEqual([false, null]);
    const response = await checkout(id);
    expect(response.statusCode, response.body).toBe(201);
    expect((await attempts(id)).map((entry) => entry.status).sort()).toEqual(["expired", "open"]);
  });

  it("stops being one when an admin closes the attempt", async () => {
    const { id, attempt } = await opened();
    await change(attempt, { status: "abandoned", providerPaidSeenAt: new Date(), resolvedAt: new Date() });
    expect(await shown(id)).toEqual([false, null]);
    expect((await checkout(id)).statusCode).toBe(201);
  });
});

describe("an invoice and its receipt", () => {
  it("show no provider id, page address or raw failure, and the receipt only once paid", async () => {
    const { id, attempt } = await opened();
    await ok(deliver(app, "stripe", failed(attempt)));
    const before = await request("GET", `/invoices/${id}`, undefined, null);
    expect(before.json()).toMatchObject({ lastPayment: "failed", receiptNumber: null });
    for (const secret of [attempt.externalId!, "card_declined", "checkout.stripe.test"]) expect(before.body).not.toContain(secret);
    expect((await request("GET", `/invoices/${id}/receipt`, undefined, null)).statusCode).toBe(404);

    const profile = { legalName: "Aurora Films LLP", address: "1 Quay", country: "in", taxNumber: "", expectedRowVersion: 0 };
    const saved = await request("PATCH", "/profile", profile, null);
    expect(saved.json()).toMatchObject({ profile: { country: "IN", rowVersion: 1 } });
    expect((await request("PATCH", "/profile", profile, null)).statusCode).toBe(409);

    await ok(deliver(app, "stripe", paid(attempt)));
    const receipt = await request("GET", `/invoices/${id}/receipt`, undefined, null);
    expect(receipt.json()).toMatchObject({ receipt: { number: expect.stringMatching(/^RCT-\d{4}-\d{6}$/), buyer: { name: "Aurora Films LLP" } } });
  });
});
