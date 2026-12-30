/**
 * A provider sends a burst from few addresses, and a 429 counts against it
 * (Razorpay switches a webhook off after a day of failures). A signed delivery is
 * therefore never limited; what is refused for its signature still is.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app, startHarnessWith, stopHarness } from "../test/fixtures.js";
import { deliver } from "../test/providers.js";

const MAX = 5;

beforeAll(() => startHarnessWith(undefined, undefined, undefined, { rateLimitMax: MAX }), 60_000);
afterAll(stopHarness);

// Events Codec does not use: answered 200, nothing written.
const stripe = () => ({ id: `evt_${randomUUID()}`, type: "customer.created", livemode: false, data: { object: {} } });
const razorpay = () => ({ event: "order.paid", payload: {}, id: randomUUID() });

const statuses = async (count: number, send: () => Promise<{ statusCode: number }>) => {
  const answers: number[] = [];
  for (let sent = 0; sent < count; sent++) answers.push((await send()).statusCode);
  return answers;
};

// Names every object answers to, and one that is no provider at all.
const NO_PROVIDER = ["constructor", "__proto__", "toString", "hasOwnProperty", "paypal"];
const unknown = (provider: string, headers: Record<string, string>) => () =>
  app.inject({
    method: "POST",
    url: `/api/v1/webhooks/billing/${provider}`,
    headers: { "content-type": "application/json", ...headers },
    payload: "{}",
    remoteAddress: "203.0.113.9",
  });

describe("a delivery to a provider that does not exist", () => {
  it("is refused like a bad signature, counted, and never an error", async () => {
    const answers: number[] = [];
    for (const provider of NO_PROVIDER) answers.push((await unknown(provider, { "stripe-signature": "t=1,v1=no" })()).statusCode);
    expect(answers).toEqual(Array(MAX).fill(401));
    for (const provider of NO_PROVIDER) {
      expect((await unknown(provider, { "x-razorpay-signature": "no" })()).statusCode, provider).toBe(429);
      expect((await unknown(provider, {})()).statusCode, provider).toBe(429);
    }
  });
});

describe("the webhook route and the request limit", () => {
  const signed = async () => {
    expect(await statuses(MAX * 3, () => deliver(app, "stripe", stripe()))).toEqual(Array(MAX * 3).fill(200));
    expect(await statuses(MAX * 3, () => deliver(app, "razorpay", razorpay()))).toEqual(Array(MAX * 3).fill(200));
  };

  it("takes every signed delivery", signed);

  it("limits the refused ones, and still takes the signed ones from the same address", async () => {
    const forged = () => deliver(app, "stripe", stripe(), { secret: "whsec_not_ours" });
    expect(await statuses(MAX + 2, forged)).toEqual([...Array(MAX).fill(401), 429, 429]);
    const limited = await forged();
    expect(limited.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    await signed();
  });
});
