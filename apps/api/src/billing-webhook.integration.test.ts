/**
 * A9: the billing webhook accepts only deliveries signed over the raw body
 * with a fresh timestamp, and a refused one changes nothing.
 */
import { signBillingWebhook } from "@repo/billing";
import { billingWebhookEvents, eq, workspaceInvoices } from "@repo/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
