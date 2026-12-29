/**
 * A9: the billing webhook accepts only deliveries signed over the raw body
 * with a fresh timestamp, and a refused one changes nothing.
 */
import { signBillingWebhook } from "@repo/billing";
import { and, auditLogs, billingWebhookEvents, eq, isNull, notifications, sql, workspaceInvoices, workspaces } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eventRows, runInbox } from "../test/consume.js";
import { app, handle, signedWebhook, startHarness, stopHarness, WEBHOOK_SECRET } from "../test/fixtures.js";

const INVOICE = "webhook-invoice";
let n = 0;
const paid = () => ({
  eventId: `evt-webhook-${++n}`,
  eventType: "invoice.paid",
  workspaceId: "a",
  invoiceId: INVOICE,
  amountCents: 9900,
  currency: "usd",
});

const send = (body: string, headers: Record<string, string>) =>
  app.inject({
    method: "POST",
    url: "/api/v1/webhooks/billing/manual",
    headers: { "content-type": "application/json", ...headers },
    payload: body,
  });

async function expectUnchanged(eventId: string) {
  const [invoice] = await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, INVOICE));
  expect(invoice?.status).toBe("open");
  const events = await handle.db.select().from(billingWebhookEvents).where(eq(billingWebhookEvents.eventId, eventId));
  expect(events).toHaveLength(0);
}

function expectRefused(response: { statusCode: number; json: () => unknown }) {
  expect(response.statusCode).toBe(401);
  expect(response.json()).toEqual({ code: "INVALID_SIGNATURE", message: "Webhook signature invalid." });
}

beforeAll(async () => {
  await startHarness();
  await handle.db.insert(workspaceInvoices).values({
    id: INVOICE,
    workspaceId: "a",
    amountCents: 9900,
    currency: "usd",
    status: "open",
    dueAt: new Date(Date.now() + 86_400_000),
  });
});
afterAll(stopHarness);

describe("refused deliveries", () => {
  it("unsigned: 401 and nothing changes", async () => {
    const event = paid();
    expectRefused(await send(JSON.stringify(event), {}));
    await expectUnchanged(event.eventId);
  });

  it("unsigned with a body that would not parse: still 401, not 400", async () => {
    expectRefused(await send(JSON.stringify({ nonsense: true }), {}));
  });

  it("a bad signature, or one for another body: 401", async () => {
    const event = paid();
    const body = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    expectRefused(await send(body, { "x-billing-timestamp": ts, "x-billing-signature": "0".repeat(64) }));
    const otherBody = JSON.stringify({ ...event, amountCents: 1 });
    expectRefused(
      await send(body, { "x-billing-timestamp": ts, "x-billing-signature": signBillingWebhook(WEBHOOK_SECRET, ts, otherBody) }),
    );
    expectRefused(
      await send(body, { "x-billing-timestamp": ts, "x-billing-signature": signBillingWebhook("wrong-secret", ts, body) }),
    );
    // The timestamp is signed too: a MAC over the body alone does not pass.
    const { createHmac } = await import("node:crypto");
    const bodyOnly = createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
    expectRefused(await send(body, { "x-billing-timestamp": ts, "x-billing-signature": bodyOnly }));
    await expectUnchanged(event.eventId);
  });

  it("a timestamp outside ±5 minutes, or none: 401", async () => {
    const event = paid();
    const now = Math.floor(Date.now() / 1000);
    expectRefused(await signedWebhook("manual", event, { timestamp: now - 301 }));
    expectRefused(await signedWebhook("manual", event, { timestamp: now + 301 }));
    const body = JSON.stringify(event);
    expectRefused(await send(body, { "x-billing-signature": signBillingWebhook(WEBHOOK_SECRET, "", body) }));
    await expectUnchanged(event.eventId);
  });

  it("a server with no secret refuses even a well-signed delivery", async () => {
    const { buildApiServer } = await import("./app.js");
    const { createAuth } = await import("@repo/auth");
    const server = await buildApiServer({
      db: handle.db,
      auth: createAuth({
        db: handle.db,
        secret: "no-secret-server-0123456789abcdef0123",
        baseURL: "http://localhost:4000",
        appURL: "http://localhost:3000",
        rootDomain: "localhost",
      }),
      domainConfig: {
        nodeEnv: "test",
        rootDomain: "localhost",
        appDomain: "app.localhost",
        apiDomain: "api.localhost",
        realtimeDomain: "ws.localhost",
        appUrl: "http://localhost:3000",
        apiUrl: "http://localhost:4000",
      },
      sendEmail: async () => undefined,
      billingWebhookSecret: "",
    });
    const event = paid();
    expectRefused(await signedWebhook("manual", event, { server }));
    await server.close();
    await expectUnchanged(event.eventId);
  });
});

describe("accepted deliveries", () => {
  it("the signature covers the raw bytes, whatever their spacing", async () => {
    const event = paid();
    const body = JSON.stringify(event, null, 2);
    const ts = String(Math.floor(Date.now() / 1000));
    const response = await send(body, {
      "x-billing-timestamp": ts,
      "x-billing-signature": `sha256=${signBillingWebhook(WEBHOOK_SECRET, ts, body)}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ deduplicated: false });
    const [invoice] = await handle.db.select().from(workspaceInvoices).where(eq(workspaceInvoices.id, INVOICE));
    expect(invoice?.status).toBe("paid");

    // The same event id again, freshly signed: a no-op.
    const replay = await signedWebhook("manual", event);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ deduplicated: true });
  });
});

describe("the body is parsed only after the signature passes", () => {
  it("not JSON: 401 when unsigned, 400 INVALID_JSON when signed", async () => {
    expectRefused(await send("{not json", {}));
    expectRefused(await send("{not json", { "x-billing-timestamp": "1", "x-billing-signature": "0".repeat(64) }));
    const ts = String(Math.floor(Date.now() / 1000));
    const signed = await send("{not json", {
      "x-billing-timestamp": ts,
      "x-billing-signature": signBillingWebhook(WEBHOOK_SECRET, ts, "{not json"),
    });
    expect(signed.statusCode).toBe(400);
    expect(signed.json()).toEqual({ code: "INVALID_JSON", message: "The webhook body is not valid JSON." });
  });
});

describe("each event is applied once", () => {
  it("two parallel deliveries of one event: one applies, the other is a no-op", async () => {
    for (let round = 0; round < 5; round++) {
      const invoiceId = `webhook-parallel-${round}`;
      await handle.db.insert(workspaceInvoices).values({
        id: invoiceId,
        workspaceId: "a",
        amountCents: 500,
        currency: "usd",
        status: "open",
        kind: "storage", storageGb: 1,
        dueAt: new Date(Date.now() + 86_400_000),
      });
      const quotaBefore = await quota();
      const event = { ...paid(), invoiceId, amountCents: 500 };
      const responses = await Promise.all([signedWebhook("manual", event), signedWebhook("manual", event)]);
      expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
      expect(responses.map((r) => (r.json() as { deduplicated: boolean }).deduplicated).sort()).toEqual([false, true]);
      const events = await handle.db.select().from(billingWebhookEvents).where(eq(billingWebhookEvents.eventId, event.eventId));
      expect(events).toHaveLength(1);
      const audits = await handle.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.action, "billing.invoice_paid"), sql`${auditLogs.metadata}->>'eventId' = ${event.eventId}`));
      expect(audits).toHaveLength(1);
      expect((await quota()) - quotaBefore).toBe(1_000_000_000);
    }
  });

  it("event ids are unique per provider, not across providers", async () => {
    const event = { ...paid(), eventType: "subscription.overage_enabled", occurredAt: new Date().toISOString() };
    const manual = await signedWebhook("manual", event);
    const stripe = await signedWebhook("stripe", event);
    expect([manual.json(), stripe.json()]).toMatchObject([{ deduplicated: false }, { deduplicated: false }]);
    expect((await signedWebhook("stripe", event)).json()).toMatchObject({ deduplicated: true });
  });
});

describe("what the owners are told", () => {
  const invoice = (id: string, over: Partial<typeof workspaceInvoices.$inferInsert> = {}) =>
    handle.db.insert(workspaceInvoices).values({ id, workspaceId: "a", amountCents: 9900, currency: "usd", status: "open", dueAt: new Date(Date.now() + 86_400_000), ...over });
  const told = async (invoiceId: string) => {
    await handle.db.delete(notifications).where(eq(notifications.workspaceId, "a"));
    await runInbox(handle, [invoiceId]);
    const rows = await handle.db.select().from(notifications).where(eq(notifications.workspaceId, "a"));
    return rows.map(({ type, title, body, linkUrl }) => ({ type, title, body, linkUrl })).sort((a, b) => (a.type < b.type ? -1 : 1));
  };

  it("a payment, and the storage it bought, once however often it is delivered", async () => {
    await invoice("told-paid", { kind: "storage", storageGb: 50 });
    const event = { ...paid(), invoiceId: "told-paid" };
    for (let i = 0; i < 2; i++) expect((await signedWebhook("manual", event)).statusCode).toBe(200);
    await signedWebhook("stripe", { ...event, eventId: `${event.eventId}-again` });
    expect(await told("told-paid")).toEqual([
      { type: "billing", title: "Payment confirmed", body: "The invoice was paid and recorded on your workspace account.", linkUrl: "/billing" },
      { type: "storage_alert", title: "Storage capacity added", body: "50 GB was added to the workspace storage entitlement.", linkUrl: "/billing" },
    ]);
  });

  it("nothing of a payment that does not match, and nothing of a failure paid since", async () => {
    await invoice("told-wrong");
    await signedWebhook("manual", { ...paid(), invoiceId: "told-wrong", amountCents: 1 });
    expect(await eventRows(handle, ["told-wrong"])).toEqual([]);
    const failure = { eventId: `evt-failure-${++n}`, eventType: "invoice.payment_failed", workspaceId: "a", invoiceId: "told-wrong" };
    await signedWebhook("manual", failure);
    await handle.db.update(workspaceInvoices).set({ status: "paid" }).where(eq(workspaceInvoices.id, "told-wrong"));
    expect(await told("told-wrong")).toEqual([]);
    await handle.db.update(workspaces).set({ status: "active", lockSource: null }).where(eq(workspaces.id, "a"));
  });

  it("the provider's name does not matter: the same event id from two providers is two notifications", async () => {
    const eventId = `evt-shared-${++n}`;
    const open = async (id: string) =>
      handle.db.insert(workspaceInvoices).values({
        id,
        workspaceId: "a",
        amountCents: 9900,
        currency: "usd",
        status: "open",
        dueAt: new Date(Date.now() + 86_400_000),
      });
    await open(`${eventId}-m`);
    await open(`${eventId}-s`);
    const failed = (invoiceId: string) => ({ eventId, eventType: "invoice.payment_failed", workspaceId: "a", invoiceId });
    expect((await signedWebhook("manual", failed(`${eventId}-m`))).json()).toMatchObject({ deduplicated: false, applied: true });
    expect((await signedWebhook("stripe", failed(`${eventId}-s`))).json()).toMatchObject({ deduplicated: false, applied: true });
    for (const id of [`${eventId}-m`, `${eventId}-s`]) expect(await told(id)).toMatchObject([{ type: "payment_overdue", title: "Payment failed", linkUrl: "/billing" }]);
  });
});

describe("overage toggles apply in event order", () => {
  const toggle = (enabled: boolean, occurredAt: Date) =>
    signedWebhook("manual", {
      eventId: `evt-overage-${++n}`,
      eventType: enabled ? "subscription.overage_enabled" : "subscription.overage_disabled",
      workspaceId: "a",
      occurredAt: occurredAt.toISOString(),
    });

  it("an older toggle that arrives late changes nothing", async () => {
    const t = Date.now() + 60_000; // later than any toggle sent above
    const newer = await toggle(true, new Date(t + 2_000));
    expect(newer.statusCode).toBe(200);
    expect(newer.json()).toMatchObject({ deduplicated: false, applied: true });
    expect(await overage()).toBe(true);

    const late = await toggle(false, new Date(t + 1_000));
    expect(late.statusCode).toBe(200);
    expect(late.json()).toMatchObject({ deduplicated: false, applied: false });
    expect(await overage()).toBe(true);

    const newest = await toggle(false, new Date(t + 3_000));
    expect(newest.json()).toMatchObject({ applied: true });
    expect(await overage()).toBe(false);
  });

  it("a toggle without occurredAt is refused and not recorded", async () => {
    const eventId = `evt-overage-${++n}`;
    const response = await signedWebhook("manual", { eventId, eventType: "subscription.overage_enabled", workspaceId: "a" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      code: "INVALID_SUBSCRIPTION_EVENT",
      message: "A subscription event needs occurredAt.",
    });
    expect(await handle.db.select().from(billingWebhookEvents).where(eq(billingWebhookEvents.eventId, eventId))).toHaveLength(0);
  });
});

it("every row written here for no user names who it was instead (B8)", async () => {
  const rows = await handle.db.select().from(auditLogs).where(isNull(auditLogs.actorUserId));
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((row) => !row.metadata.actor).map((row) => row.action)).toEqual([]);
});

async function workspaceA() {
  const [row] = await handle.db.select().from(workspaces).where(eq(workspaces.id, "a"));
  return row!;
}
const quota = async () => Number((await workspaceA()).planConfig.storageQuotaBytes);
const overage = async () => (await workspaceA()).planConfig.overageEnabled;
