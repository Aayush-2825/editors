/** Signed, made-up messages and a fake `fetch`: no test calls a provider. */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { paymentProvidersFromEnv, ProviderUnavailableError, razorpayProvider, stripeProvider, type Fetch } from "./providers.js";

const NOW = 1_900_000_000;
const mac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");
const raw = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
const stripe = (fetch?: Fetch) => stripeProvider({ secretKey: "sk_test_fixture", webhookSecrets: ["whsec_new", "whsec_old"], fetch });
const razorpay = (fetch?: Fetch) => razorpayProvider({ keyId: "rzp_test_fixture", keySecret: "fixture-secret", webhookSecrets: ["rzp_hook"], fetch, now: () => new Date(NOW * 1000) });

describe("Stripe signatures", () => {
  const body = '{"id":"evt_1", "type":"checkout.session.completed"}';
  const signed = (secret = "whsec_new", time = NOW, data = body) => ({ "stripe-signature": `t=${time},v1=${mac(secret, `${time}.${data}`)}` });
  const verify = (headers: Record<string, string>, data = body) => stripe().verify(raw(data), headers, NOW);

  it("accepts the raw bytes signed with either secret", () => {
    expect(verify(signed())).toBe(true);
    expect(verify(signed("whsec_old"))).toBe(true);
    expect(verify({ "stripe-signature": `t=${NOW},v1=${"0".repeat(64)},v1=${mac("whsec_new", `${NOW}.${body}`)}` })).toBe(true);
  });

  it.each([
    ["a changed byte", signed(), body.replace("evt_1", "evt_2")],
    ["the same JSON written differently", signed(), JSON.stringify(JSON.parse(body))],
    ["a wrong secret", signed("whsec_other"), body],
    ["an old time", signed("whsec_new", NOW - 301), body],
    ["a time in the future", signed("whsec_new", NOW + 301), body],
    ["a time that was not signed", { "stripe-signature": `t=${NOW},v1=${mac("whsec_new", body)}` }, body],
    ["no header", {}, body],
    ["no signature in it", { "stripe-signature": `t=${NOW}` }, body],
  ])("refuses %s", (_name, headers, data) => {
    expect(verify(headers as Record<string, string>, data as string)).toBe(false);
  });
});

describe("Razorpay signatures", () => {
  const body = '{"event":"payment_link.paid"}';
  it("is over the raw body alone", () => {
    const headers = { "x-razorpay-signature": mac("rzp_hook", body) };
    expect(razorpay().verify(raw(body), headers)).toBe(true);
    expect(razorpay().verify(raw(body + " "), headers)).toBe(false);
    expect(razorpay().verify(raw(body), {})).toBe(false);
    expect(razorpay().verify(raw(body), { "x-razorpay-signature": mac("other", body) })).toBe(false);
  });

  it("tells events apart by their signed body, not by the unsigned event id header", () => {
    const [a, b] = [razorpay().read(raw(body)), razorpay().read(raw(body))];
    expect(a?.eventId).toBe(b?.eventId);
    expect(razorpay().read(raw('{"event":"payment_link.expired"}'))?.eventId).not.toBe(a?.eventId);
  });
});

describe("Stripe messages", () => {
  const read = (type: string, object: object) => stripe().read(raw({ id: "evt_1", type, livemode: false, data: { object } }))?.message;
  const session = { id: "cs_1", client_reference_id: "att_1", payment_intent: "pi_1", amount_total: 9900, currency: "usd", payment_status: "paid", customer_details: { email: "payer@example.test" } };

  it("is paid only when the status says so", () => {
    expect(read("checkout.session.completed", session)).toEqual({ type: "paid", externalId: "cs_1", reference: "att_1", paymentId: "pi_1", amountCents: 9900, currency: "USD" });
    expect(read("checkout.session.completed", { ...session, payment_status: "unpaid" })).toEqual({ type: "ignored" });
    expect(read("checkout.session.async_payment_succeeded", session)).toMatchObject({ type: "paid" });
  });

  it("reads an expiry, a refused card and a refund, and ignores the rest", () => {
    expect(read("checkout.session.expired", session)).toEqual({ type: "expired", externalId: "cs_1", reference: "att_1" });
    expect(read("payment_intent.payment_failed", { id: "pi_1", metadata: { attempt_id: "att_1" }, last_payment_error: { code: "card_declined" } })).toEqual({ type: "failed", externalId: null, reference: "att_1", paymentId: "pi_1", code: "card_declined" });
    expect(read("charge.refunded", { payment_intent: "pi_1", amount_refunded: 100 })).toMatchObject({ type: "reversed", what: "refund", paymentId: "pi_1" });
    expect(read("customer.created", { id: "cus_1" })).toEqual({ type: "ignored" });
  });

  it("is nothing when the body is no message", () => {
    expect(stripe().read(raw("not json"))).toBeNull();
    expect(stripe().read(raw({ type: "x" }))).toBeNull();
  });
});

describe("Razorpay messages", () => {
  const read = (event: string, payload: object) => razorpay().read(raw({ event, payload }))?.message;
  const link = { entity: { id: "plink_1", reference_id: "att_1", amount: 9900, amount_paid: 9900, currency: "INR", status: "paid" } };
  const payment = { entity: { id: "pay_1", email: "payer@example.test", contact: "+910000000000", notes: {} } };

  it("takes the amount that was paid", () => {
    expect(read("payment_link.paid", { payment_link: link, payment })).toEqual({ type: "paid", externalId: "plink_1", reference: "att_1", paymentId: "pay_1", amountCents: 9900, currency: "INR" });
  });

  it("reads an expiry and ignores what it does not use", () => {
    expect(read("payment_link.cancelled", { payment_link: link })).toEqual({ type: "expired", externalId: "plink_1", reference: "att_1" });
    expect(read("payment.captured", { payment })).toEqual({ type: "ignored" });
  });
});

describe("payment pages", () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answering = (...answers: [number, object][]): Fetch => async (url, init) => {
    calls.push({ url: String(url), init: init! });
    const [status, body] = answers.shift()!;
    return new Response(JSON.stringify(body), { status });
  };
  const request = { reference: "att_1", amountCents: 9900, currency: "USD", description: "Invoice INV-1", returnUrl: "https://a.example.test/billing" };

  it("asks Stripe for our amount, with our reference as the idempotency key", async () => {
    calls.length = 0;
    const page = await stripe(answering([200, { id: "cs_1", url: "https://pay.test/cs_1", expires_at: NOW }])).createPage(request);
    expect(page).toEqual({ externalId: "cs_1", url: "https://pay.test/cs_1", expiresAt: new Date(NOW * 1000) });
    const form = new URLSearchParams(String(calls[0]!.init.body));
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("9900");
    expect(form.get("client_reference_id")).toBe("att_1");
    expect((calls[0]!.init.headers as Record<string, string>)["idempotency-key"]).toBe("att_1");
  });

  it("finds the Razorpay link an unanswered try had made", async () => {
    calls.length = 0;
    const link = { id: "plink_1", reference_id: "att_1", short_url: "https://pay.test/p", expire_by: NOW, status: "created" };
    const page = await razorpay(answering([400, {}], [200, { payment_links: [link] }])).createPage({ ...request, currency: "INR" });
    expect(page.externalId).toBe("plink_1");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ amount: 9900, currency: "INR", accept_partial: false, reference_id: "att_1" });
  });

  it("says paid when a page cannot be closed because it was", async () => {
    expect(await stripe(answering([400, {}], [200, { status: "complete", payment_status: "paid" }])).closePage("cs_1")).toBe("paid");
    expect(await razorpay(answering([400, {}], [200, { status: "paid" }])).closePage("plink_1")).toBe("paid");
    expect(await stripe(answering([400, {}], [200, { status: "expired" }])).closePage("cs_1")).toBe("closed");
  });

  it("puts no key, body or cause in its error", async () => {
    const failing: Fetch = async () => {
      throw new Error("request with Bearer sk_test_fixture failed");
    };
    for (const provider of [stripe(failing), stripe(answering([401, { error: { message: "Invalid API Key: sk_test_fixture" } }]))]) {
      const error = await provider.pageState("cs_1").catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ProviderUnavailableError);
      expect(`${(error as Error).message} ${JSON.stringify(error)} ${String((error as Error).cause)}`).not.toContain("fixture");
    }
  });
});

describe("the providers a server offers", () => {
  const full = { STRIPE_SECRET_KEY: "sk_test_a", STRIPE_WEBHOOK_SECRET: "whsec_a", RAZORPAY_KEY_ID: "rzp_test_a", RAZORPAY_KEY_SECRET: "s", RAZORPAY_WEBHOOK_SECRET: "w" };

  it("are those with all of their variables", () => {
    expect(Object.keys(paymentProvidersFromEnv({}))).toEqual([]);
    expect(Object.keys(paymentProvidersFromEnv(full))).toEqual(["stripe", "razorpay"]);
    expect(Object.keys(paymentProvidersFromEnv({ STRIPE_SECRET_KEY: "sk_test_a" }))).toEqual([]);
  });

  it("stop a production start when half set", () => {
    expect(() => paymentProvidersFromEnv({ NODE_ENV: "production", STRIPE_SECRET_KEY: "sk_test_a" })).toThrow(/half configured/);
  });

  it("refuse a live key outside production, without repeating it", () => {
    const live = { ...full, STRIPE_SECRET_KEY: "sk_live_DO_NOT_PRINT" };
    expect(() => paymentProvidersFromEnv(live)).toThrow(/test keys/);
    expect(() => paymentProvidersFromEnv(live)).not.toThrow(/DO_NOT_PRINT/);
    expect(Object.keys(paymentProvidersFromEnv({ ...live, NODE_ENV: "production" }))).toContain("stripe");
  });

  it.each([
    ["stripe", { STRIPE_SECRET_KEY: "rzp_test_a" }],
    ["razorpay", { RAZORPAY_KEY_ID: "sk_test_a" }],
    ["razorpay", { RAZORPAY_KEY_ID: "rk_test_a" }],
  ])("do not take another provider's test key as %s's", (name, swapped) => {
    expect(() => paymentProvidersFromEnv({ ...full, ...swapped })).toThrow(new RegExp(`the ${name} key`));
  });

  it("take a restricted Stripe test key", () => {
    expect(Object.keys(paymentProvidersFromEnv({ ...full, STRIPE_SECRET_KEY: "rk_test_a" }))).toContain("stripe");
  });
});
