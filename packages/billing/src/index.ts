import { createHmac, timingSafeEqual } from "node:crypto";

export type SetupFeeStatus = "pending" | "paid" | "waived";
export type BillingProviderKind = "stripe" | "razorpay" | "manual";

export interface CheckoutSessionInput {
  workspaceId: string;
  workspaceName: string;
  amountCents: number;
  currency: string;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSessionResult {
  provider: BillingProviderKind;
  externalId: string;
  checkoutUrl: string;
}

export interface BillingProvider {
  readonly kind: BillingProviderKind;
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult>;
  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean;
}

export function verifyHmacSha256(
  payload: string,
  signature: string,
  secret: string,
): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  const cleanSig = signature.replace(/^sha256=/i, "").trim();
  if (expected.length !== cleanSig.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(cleanSig));
}

/** How far a delivery's signed timestamp may be from now (§5.1 replay protection). */
export const BILLING_WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

/**
 * The signature of one billing webhook delivery: hex HMAC-SHA256 over
 * `<timestamp>.<raw body>`, sent as `x-billing-signature` with the unix-seconds
 * timestamp as `x-billing-timestamp`. Signing the raw bytes means the check
 * does not depend on how a JSON body is re-serialised.
 */
export function signBillingWebhook(secret: string, timestamp: number | string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

export function verifyBillingWebhook(input: {
  secret: string | undefined;
  rawBody: string | undefined;
  signature: string | undefined;
  timestamp: string | undefined;
  nowSeconds?: number;
}): boolean {
  const { secret, rawBody, signature, timestamp } = input;
  if (!secret || rawBody === undefined || !signature || !timestamp || !/^\d{1,12}$/.test(timestamp)) {
    return false;
  }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > BILLING_WEBHOOK_TOLERANCE_SECONDS) return false;
  return verifyHmacSha256(`${timestamp}.${rawBody}`, signature, secret);
}

export class StripeBillingAdapter implements BillingProvider {
  readonly kind = "stripe" as const;

  async createCheckoutSession(
    input: CheckoutSessionInput,
  ): Promise<CheckoutSessionResult> {
    return {
      provider: "stripe",
      externalId: `cs_stripe_${input.workspaceId}_${Date.now()}`,
      checkoutUrl: `${input.successUrl}?provider=stripe&workspaceId=${encodeURIComponent(input.workspaceId)}`,
    };
  }

  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    return verifyHmacSha256(payload, signature, secret);
  }
}

export class RazorpayBillingAdapter implements BillingProvider {
  readonly kind = "razorpay" as const;

  async createCheckoutSession(
    input: CheckoutSessionInput,
  ): Promise<CheckoutSessionResult> {
    return {
      provider: "razorpay",
      externalId: `order_rzp_${input.workspaceId}_${Date.now()}`,
      checkoutUrl: `${input.successUrl}?provider=razorpay&workspaceId=${encodeURIComponent(input.workspaceId)}`,
    };
  }

  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    return verifyHmacSha256(payload, signature, secret);
  }
}

export class ManualBillingAdapter implements BillingProvider {
  readonly kind = "manual" as const;

  async createCheckoutSession(
    input: CheckoutSessionInput,
  ): Promise<CheckoutSessionResult> {
    return {
      provider: "manual",
      externalId: `manual_${input.workspaceId}_${Date.now()}`,
      checkoutUrl: input.successUrl,
    };
  }

  verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
    return verifyHmacSha256(payload, signature, secret);
  }
}

export function getBillingProvider(kind: BillingProviderKind): BillingProvider {
  if (kind === "stripe") return new StripeBillingAdapter();
  if (kind === "razorpay") return new RazorpayBillingAdapter();
  return new ManualBillingAdapter();
}
