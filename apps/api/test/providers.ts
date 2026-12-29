/**
 * Stripe and Razorpay for tests: the real adapters over a `fetch` that answers
 * from memory, and messages signed with fixture secrets. Nothing leaves the
 * process and no key here is one a provider knows.
 */
import { createHmac } from "node:crypto";
import { razorpayProvider, stripeProvider, type PaymentProviders } from "@repo/billing";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

export const STRIPE_WEBHOOK_SECRET = "whsec_fixture_only";
export const RAZORPAY_WEBHOOK_SECRET = "rzp_whsec_fixture_only";

interface FakePage {
  status: "open" | "paid" | "closed";
}

export const fakeProviders = {
  /** Every call made, as `METHOD url`, and what it sent. */
  calls: [] as { call: string; body: string; headers: Record<string, string> }[],
  pages: new Map<string, FakePage>(),
  /** No call is answered while this is set. */
  down: false,
  /** Runs while a page is being made, with no lock held by the caller. */
  whileCreating: null as null | (() => Promise<void>),
  reset() {
    this.calls.length = 0;
    this.pages.clear();
    this.down = false;
    this.whileCreating = null;
  },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? init.body : "";
  fakeProviders.calls.push({ call: `${method} ${url.host}${url.pathname}`, body, headers: (init?.headers ?? {}) as Record<string, string> });
  if (fakeProviders.down) throw new Error("no network in tests");
  const stripe = url.host === "api.stripe.com";
  const [, , , id, action] = url.pathname.split("/");
  // `/v1/checkout/sessions[/id[/expire]]` and `/v1/payment_links[/id[/cancel]]`.
  const [pageId, verb] = stripe ? [url.pathname.split("/")[4], url.pathname.split("/")[5]] : [id, action];
  const shown = (externalId: string, page: FakePage) =>
    stripe
      ? { id: externalId, status: page.status === "paid" ? "complete" : page.status === "open" ? "open" : "expired", payment_status: page.status === "paid" ? "paid" : "unpaid" }
      : { id: externalId, status: page.status === "paid" ? "paid" : page.status === "open" ? "created" : "cancelled" };
  if (method === "POST" && !pageId) {
    await fakeProviders.whileCreating?.();
    const reference = stripe ? new URLSearchParams(body).get("client_reference_id")! : (JSON.parse(body) as { reference_id: string }).reference_id;
    const externalId = `${stripe ? "cs_test_" : "plink_"}${reference}`;
    fakeProviders.pages.set(externalId, { status: "open" });
    const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    return json(
      stripe
        ? { id: externalId, url: `https://checkout.stripe.test/${externalId}`, expires_at: expires }
        : { id: externalId, short_url: `https://rzp.test/${externalId}`, expire_by: expires },
    );
  }
  const page = pageId ? fakeProviders.pages.get(pageId) : undefined;
  if (!page) return json({}, 404);
  if (verb) {
    if (page.status !== "open") return json({}, 400);
    page.status = "closed";
  }
  return json(shown(pageId!, page));
};

export const testProviders = (): PaymentProviders => ({
  stripe: stripeProvider({ secretKey: "sk_test_fixture_only", webhookSecrets: [STRIPE_WEBHOOK_SECRET], fetch: fetcher }),
  razorpay: razorpayProvider({ keyId: "rzp_test_fixture_only", keySecret: "fixture_only", webhookSecrets: [RAZORPAY_WEBHOOK_SECRET], fetch: fetcher }),
});

const hmac = (secret: string, value: string) => createHmac("sha256", secret).update(value).digest("hex");

/** A delivery signed as the provider signs it. */
export function deliver(
  server: FastifyInstance,
  provider: "stripe" | "razorpay",
  payload: object,
  options: { secret?: string; timestamp?: number; body?: string } = {},
): Promise<LightMyRequestResponse> {
  const signed = JSON.stringify(payload);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const headers: Record<string, string> =
    provider === "stripe"
      ? { "stripe-signature": `t=${timestamp},v1=${hmac(options.secret ?? STRIPE_WEBHOOK_SECRET, `${timestamp}.${signed}`)}` }
      : { "x-razorpay-signature": hmac(options.secret ?? RAZORPAY_WEBHOOK_SECRET, signed) };
  return server.inject({
    method: "POST",
    url: `/api/v1/webhooks/billing/${provider}`,
    headers: { "content-type": "application/json", ...headers },
    // `body` sends other bytes than the signed ones.
    payload: options.body ?? signed,
  });
}
