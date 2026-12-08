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
