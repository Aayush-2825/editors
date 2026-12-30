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
