/**
 * Stripe and Razorpay behind one shape (BILLING-AUTOMATION-PLAN §6, §9). Plain
 * HTTPS; a provider only collects, and every amount sent to it is one of our
 * invoices'. No key, secret, signature or response body is ever logged, put in
 * an error or returned.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type OnlineProvider = "stripe" | "razorpay";

export interface PaymentPageRequest {
  /** Our attempt's id: the provider's idempotency key and the reference its messages carry. */
  readonly reference: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly description: string;
  /** Where the payer's browser comes back to. It changes nothing by itself. */
  readonly returnUrl: string;
  /** Where "back" on the payment page leads, when that is not the same place. */
  readonly cancelUrl?: string;
}

export interface PaymentPage {
  readonly externalId: string;
  readonly url: string;
  readonly expiresAt: Date;
}

export type ProviderMessage =
  | {
      readonly type: "paid";
      readonly externalId: string | null;
      readonly reference: string | null;
      readonly paymentId: string | null;
      readonly amountCents: number;
      readonly currency: string;
    }
  | { readonly type: "expired"; readonly externalId: string; readonly reference: string | null }
  | { readonly type: "failed"; readonly externalId: string | null; readonly reference: string | null; readonly paymentId: string | null; readonly code: string }
  | { readonly type: "reversed"; readonly reference: string | null; readonly paymentId: string | null; readonly what: "refund" | "dispute"; readonly amountCents: number | null }
  | { readonly type: "ignored" };

export interface ReadWebhook {
  /** Told apart by signed content only: the replay ledger is keyed by it. */
  readonly eventId: string;
  readonly eventType: string;
  readonly testMode: boolean;
  readonly message: ProviderMessage;
}

export type Headers = Readonly<Record<string, string | string[] | undefined>>;

export interface PaymentProvider {
  readonly name: OnlineProvider;
  createPage(input: PaymentPageRequest): Promise<PaymentPage>;
  /** Stops the page from taking money. `paid` when it already has. */
  closePage(externalId: string): Promise<"closed" | "paid">;
  pageState(externalId: string): Promise<"paid" | "open" | "closed">;
  /** Over the raw bytes, before anything is parsed. */
  verify(rawBody: Buffer, headers: Headers, nowSeconds?: number): boolean;
  /** `null` when the signed body is not a message of this provider. */
  read(rawBody: Buffer): ReadWebhook | null;
}

/** The provider did not answer, or refused. The message says which call and the status, nothing more. */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: OnlineProvider,
    readonly status: number | null,
    call: string,
  ) {
    super(`${provider} ${call} failed (${status ?? "no answer"})`);
    this.name = "ProviderUnavailableError";
  }
}

export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;
const PAGE_LIFETIME_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 10_000;

export type Fetch = typeof fetch;

const hmac = (secret: string, ...parts: (string | Buffer)[]) => {
  const mac = createHmac("sha256", secret);
  for (const part of parts) mac.update(part);
  return mac.digest();
};

/** Any of the secrets: during a change the old and the new are both accepted. */
const signedByOne = (secrets: readonly string[], signature: string, ...parts: (string | Buffer)[]) => {
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const given = Buffer.from(signature, "hex");
  return secrets.some((secret) => timingSafeEqual(hmac(secret, ...parts), given));
};

const header = (headers: Headers, name: string) => {
  const value = headers[name];
  return typeof value === "string" ? value : undefined;
};

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const string = (value: unknown): string | null => (typeof value === "string" && value !== "" && value.length <= 200 ? value : null);
const amount = (value: unknown): number | null => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

function parse(rawBody: Buffer): Json | null {
  try {
    return object(JSON.parse(rawBody.toString("utf8")));
  } catch {
    return null;
  }
}

async function call(provider: OnlineProvider, fetcher: Fetch, what: string, url: string, init: RequestInit): Promise<Json> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    // The cause can carry the request, and with it the key.
    throw new ProviderUnavailableError(provider, null, what);
  }
  if (!response.ok) throw new ProviderUnavailableError(provider, response.status, what);
  try {
    return object(await response.json());
  } catch {
    throw new ProviderUnavailableError(provider, response.status, what);
  }
}

export function stripeProvider(config: { secretKey: string; webhookSecrets: readonly string[]; fetch?: Fetch; baseUrl?: string }): PaymentProvider {
  const fetcher = config.fetch ?? fetch;
  const base = `${config.baseUrl ?? "https://api.stripe.com"}/v1/checkout/sessions`;
  const authorization = `Bearer ${config.secretKey}`;
  const send = (what: string, path: string, body?: URLSearchParams, idempotencyKey?: string) =>
    call("stripe", fetcher, what, `${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization,
        ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      ...(body ? { body: body.toString() } : {}),
    });
  const state = (session: Json): "paid" | "open" | "closed" => {
    // `complete` without `paid` is money still on its way: it must be waited for, not replaced.
    if (session.status === "complete" || session.payment_status === "paid") return "paid";
    return session.status === "open" ? "open" : "closed";
  };
  const sessionPath = (id: string) => `/${encodeURIComponent(id)}`;

  return {
    name: "stripe",
    async createPage(input) {
      const session = await send(
        "create page",
        "",
        new URLSearchParams({
          mode: "payment",
          client_reference_id: input.reference,
          "metadata[attempt_id]": input.reference,
          "payment_intent_data[metadata][attempt_id]": input.reference,
          "line_items[0][quantity]": "1",
          "line_items[0][price_data][currency]": input.currency.toLowerCase(),
          "line_items[0][price_data][unit_amount]": String(input.amountCents),
          "line_items[0][price_data][product_data][name]": input.description,
          success_url: input.returnUrl,
          cancel_url: input.cancelUrl ?? input.returnUrl,
        }),
        input.reference,
      );
      const externalId = string(session.id);
      const url = typeof session.url === "string" ? session.url : null;
      const expiresAt = amount(session.expires_at);
      if (!externalId || !url || !expiresAt) throw new ProviderUnavailableError("stripe", 200, "create page");
      return { externalId, url, expiresAt: new Date(expiresAt * 1000) };
    },
    async closePage(externalId) {
      try {
        await send("expire page", `${sessionPath(externalId)}/expire`, new URLSearchParams());
        return "closed";
      } catch (error) {
        // Only an open session can be expired; ask what it is instead.
        const now = state(await send("read page", sessionPath(externalId)));
        if (now === "open") throw error;
        return now;
      }
    },
    async pageState(externalId) {
      return state(await send("read page", sessionPath(externalId)));
    },
    verify(rawBody, headers, nowSeconds = Math.floor(Date.now() / 1000)) {
      const pairs = (header(headers, "stripe-signature") ?? "").split(",").map((pair) => pair.trim().split("="));
      const timestamp = pairs.find(([key]) => key === "t")?.[1];
      if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
      if (Math.abs(nowSeconds - Number(timestamp)) > STRIPE_SIGNATURE_TOLERANCE_SECONDS) return false;
      return pairs.some(([key, value]) => key === "v1" && !!value && signedByOne(config.webhookSecrets, value, `${timestamp}.`, rawBody));
    },
    read(rawBody) {
      const event = parse(rawBody);
      const eventId = string(event?.id);
      const eventType = string(event?.type);
      if (!event || !eventId || !eventType) return null;
      const data = object(object(event.data).object);
      const reference = string(data.client_reference_id) ?? string(object(data.metadata).attempt_id);
      return { eventId, eventType, testMode: event.livemode !== true, message: stripeMessage(eventType, data, reference) };
    },
  };
}

function stripeMessage(type: string, data: Json, reference: string | null): ProviderMessage {
  const id = string(data.id);
  const paid = (): ProviderMessage => {
    const amountCents = amount(data.amount_total);
    const currency = string(data.currency);
    if (amountCents === null || !currency || !id) return { type: "ignored" };
    return { type: "paid", externalId: id, reference, paymentId: string(data.payment_intent), amountCents, currency: currency.toUpperCase() };
  };
  switch (type) {
    case "checkout.session.completed":
      // Completed is not paid: the status decides.
      return data.payment_status === "paid" ? paid() : { type: "ignored" };
    case "checkout.session.async_payment_succeeded":
      return paid();
    case "checkout.session.expired":
      return id ? { type: "expired", externalId: id, reference } : { type: "ignored" };
    case "checkout.session.async_payment_failed":
      return { type: "failed", externalId: id, reference, paymentId: string(data.payment_intent), code: "async_payment_failed" };
    case "payment_intent.payment_failed":
      return { type: "failed", externalId: null, reference, paymentId: id, code: string(object(data.last_payment_error).code) ?? "payment_failed" };
    case "charge.refunded":
      return { type: "reversed", reference, paymentId: string(data.payment_intent), what: "refund", amountCents: amount(data.amount_refunded) };
    case "charge.dispute.created":
      return { type: "reversed", reference, paymentId: string(data.payment_intent), what: "dispute", amountCents: amount(data.amount) };
    default:
      return { type: "ignored" };
  }
}

export function razorpayProvider(config: {
  keyId: string;
  keySecret: string;
  webhookSecrets: readonly string[];
  fetch?: Fetch;
  baseUrl?: string;
  now?: () => Date;
}): PaymentProvider {
  const fetcher = config.fetch ?? fetch;
  const base = `${config.baseUrl ?? "https://api.razorpay.com"}/v1/payment_links`;
  const authorization = `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64")}`;
  const send = (what: string, path: string, body?: object) =>
    call("razorpay", fetcher, what, `${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const state = (link: Json): "paid" | "open" | "closed" => {
    if (link.status === "paid" || link.status === "partially_paid") return "paid";
    return link.status === "created" ? "open" : "closed";
  };
  const page = (link: Json): PaymentPage | null => {
    const externalId = string(link.id);
    const url = typeof link.short_url === "string" ? link.short_url : null;
    const expiresAt = amount(link.expire_by);
    return externalId && url && expiresAt ? { externalId, url, expiresAt: new Date(expiresAt * 1000) } : null;
  };
  const linkPath = (id: string) => `/${encodeURIComponent(id)}`;

  return {
    name: "razorpay",
    async createPage(input) {
      const now = config.now?.() ?? new Date();
      let created: PaymentPage | null;
      try {
        created = page(
          await send("create page", "", {
            amount: input.amountCents,
            currency: input.currency,
            accept_partial: false,
            reference_id: input.reference,
            description: input.description,
            expire_by: Math.floor(now.getTime() / 1000) + PAGE_LIFETIME_SECONDS,
            notes: { attempt_id: input.reference },
            notify: { sms: false, email: false },
            callback_url: input.returnUrl,
            callback_method: "get",
          }),
        );
      } catch (error) {
        // The reference is unique there: an earlier try whose answer was lost made the link already.
        const found = await send("find page", `?reference_id=${encodeURIComponent(input.reference)}`).catch(() => null);
        const links = Array.isArray(found?.payment_links) ? (found.payment_links as unknown[]).map(object) : [];
        const link = links.find((one) => one.reference_id === input.reference && state(one) === "open");
        if (!link) throw error;
        created = page(link);
      }
      if (!created) throw new ProviderUnavailableError("razorpay", 200, "create page");
      return created;
    },
    async closePage(externalId) {
      try {
        await send("cancel page", `${linkPath(externalId)}/cancel`, {});
        return "closed";
      } catch (error) {
        const now = state(await send("read page", linkPath(externalId)));
        if (now === "open") throw error;
        return now;
      }
    },
    async pageState(externalId) {
      return state(await send("read page", linkPath(externalId)));
    },
    verify(rawBody, headers) {
      return signedByOne(config.webhookSecrets, header(headers, "x-razorpay-signature") ?? "", rawBody);
    },
    read(rawBody) {
      const event = parse(rawBody);
      const eventType = string(event?.event);
      if (!event || !eventType) return null;
      // The event id comes in a header the signature does not cover, so the body tells events apart.
      const eventId = `sha256:${createHash("sha256").update(rawBody).digest("hex")}`;
      return { eventId, eventType, testMode: false, message: razorpayMessage(eventType, object(event.payload)) };
    },
  };
}

function razorpayMessage(type: string, payload: Json): ProviderMessage {
  const entity = (name: string) => object(object(payload[name]).entity);
  const link = entity("payment_link");
  const payment = entity("payment");
  const linkId = string(link.id);
  const reference = string(link.reference_id) ?? string(object(payment.notes).attempt_id);
  switch (type) {
    case "payment_link.paid": {
      const amountCents = amount(link.amount_paid);
      const currency = string(link.currency);
      if (amountCents === null || !currency || !linkId) return { type: "ignored" };
      return { type: "paid", externalId: linkId, reference, paymentId: string(payment.id), amountCents, currency: currency.toUpperCase() };
    }
    case "payment_link.expired":
    case "payment_link.cancelled":
      return linkId ? { type: "expired", externalId: linkId, reference } : { type: "ignored" };
    case "payment.failed":
      return { type: "failed", externalId: null, reference, paymentId: string(payment.id), code: string(payment.error_code) ?? "payment_failed" };
    case "refund.processed": {
      const refund = entity("refund");
      return { type: "reversed", reference, paymentId: string(refund.payment_id), what: "refund", amountCents: amount(refund.amount) };
    }
    case "payment.dispute.created": {
      const dispute = entity("dispute");
      return { type: "reversed", reference, paymentId: string(dispute.payment_id), what: "dispute", amountCents: amount(dispute.amount) };
    }
    default:
      return { type: "ignored" };
  }
}

export type PaymentProviders = Partial<Record<OnlineProvider, PaymentProvider>>;

const PROVIDER_VARIABLES = {
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  razorpay: ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"],
} as const satisfies Record<OnlineProvider, readonly string[]>;

/** How each provider's own test keys begin: another's is not one. */
const TEST_KEY: Record<OnlineProvider, RegExp> = { stripe: /^(sk_test_|rk_test_)/, razorpay: /^rzp_test_/ };

const secretsOf = (value: string) => value.split(",").map((one) => one.trim()).filter(Boolean);

/**
 * The providers that have all of their variables; a provider without them is not
 * offered. In production half a set stops the start. Anywhere else a live key
 * stops it: only test keys may be used outside production.
 */
export function paymentProvidersFromEnv(source: Readonly<Record<string, string | undefined>>, fetcher?: Fetch): PaymentProviders {
  const production = source.NODE_ENV === "production";
  const set = (name: string) => source[name]?.trim() ?? "";
  const providers: PaymentProviders = {};
  for (const name of Object.keys(PROVIDER_VARIABLES) as OnlineProvider[]) {
    const variables = PROVIDER_VARIABLES[name];
    const present = variables.filter((variable) => set(variable));
    if (present.length === 0) continue;
    if (present.length < variables.length) {
      if (production) throw new Error(`${name} is half configured: set all of ${variables.join(", ")}, or none.`);
      continue;
    }
    const key = set(name === "stripe" ? "STRIPE_SECRET_KEY" : "RAZORPAY_KEY_ID");
    if (!production && !TEST_KEY[name].test(key)) {
      throw new Error(`Only test keys may be used outside production; the ${name} key is not one.`);
    }
    providers[name] =
      name === "stripe"
        ? stripeProvider({ secretKey: key, webhookSecrets: secretsOf(set("STRIPE_WEBHOOK_SECRET")), fetch: fetcher })
        : razorpayProvider({ keyId: key, keySecret: set("RAZORPAY_KEY_SECRET"), webhookSecrets: secretsOf(set("RAZORPAY_WEBHOOK_SECRET")), fetch: fetcher });
  }
  return providers;
}
