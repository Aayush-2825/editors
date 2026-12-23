import { z } from "zod";
import { text } from "./input.js";
import type { WorkspaceRole } from "./roles.js";
import { expectedRowVersionSchema } from "./statuses.js";

export const BYTES_PER_GB_DECIMAL = 1_000_000_000;
export const STORAGE_WARN_PERCENT = 80;
export const STORAGE_SOFT_LIMIT_PERCENT = 100;
export const GRACE_PERIOD_DAYS = 7;

/** What the owners are told of an overdue plan invoice before it locks the workspace, each once for an invoice. */
export const GRACE_REMINDERS = ["overdue", "three_days_left"] as const;
export type GraceReminder = (typeof GRACE_REMINDERS)[number];
export const GRACE_LAST_DAYS = 3;

export const BILLING_PROVIDERS = ["stripe", "razorpay", "manual"] as const;
export type BillingProviderName = (typeof BILLING_PROVIDERS)[number];

export const INVOICE_STATUSES = ["open", "overdue", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** How an invoice was paid: `provider` by the webhook, the rest typed in by a platform admin. */
export const INVOICE_PAYMENT_METHODS = ["provider", "bank_transfer", "cash", "other"] as const;
export type InvoicePaymentMethod = (typeof INVOICE_PAYMENT_METHODS)[number];
export const VOID_REASON_LENGTH = 500;
export const PAYMENT_REFERENCE_LENGTH = 160;

export const RESOURCE_CATEGORIES = [
  "editing_kit",
  "editing_assets",
  "b_roll",
  "products_brand",
  "audio_bank",
  "other",
] as const;
export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];

export const GUIDE_CATEGORIES = ["editing", "compliance", "onboarding"] as const;
export type GuideCategory = (typeof GUIDE_CATEGORIES)[number];

/** From empty to full; a later level is a higher one. */
export const STORAGE_QUOTA_LEVELS = ["ok", "warning_80", "limit_100", "blocked_110"] as const;
export type StorageQuotaLevel = (typeof STORAGE_QUOTA_LEVELS)[number];

/** The parts of a workspace's plan that decide how much it may store. */
export interface StorageAllowance {
  readonly storageQuotaBytes: number;
  readonly burstPercent: number;
}

/**
 * The one hard stop: the quota plus the plan's burst, `quota * (1 + burst / 100)`,
 * in whole bytes. Without paid overage a workspace may hold this much and no
 * more. Multiplied before dividing, so 15% of 100 is 15 and not 14.999….
 */
export function storageHardStopBytes({ storageQuotaBytes, burstPercent }: StorageAllowance): number {
  return storageQuotaBytes + Math.floor((storageQuotaBytes * burstPercent) / 100);
}

/**
 * How full a workspace is. Every level is judged in bytes; `percentUsed` is
 * rounded for display only. `blocked_110` is the hard stop at whatever burst
 * the plan has (110% is the default burst); the name is part of the API.
 */
export function computeStorageQuotaState(
  params: StorageAllowance & { readonly billedBytes: number; readonly overageEnabled: boolean },
): {
  percentUsed: number;
  level: StorageQuotaLevel;
  uploadsBlocked: boolean;
} {
  const { billedBytes, overageEnabled, burstPercent } = params;
  const quota = Math.max(1, params.storageQuotaBytes);
  const percentUsed = Math.round((billedBytes / quota) * 100);
  const atLeast = (percent: number) => billedBytes * 100 >= quota * percent;
  if (billedBytes >= storageHardStopBytes({ storageQuotaBytes: quota, burstPercent })) {
    return { percentUsed, level: "blocked_110", uploadsBlocked: !overageEnabled };
  }
  if (atLeast(STORAGE_SOFT_LIMIT_PERCENT)) return { percentUsed, level: "limit_100", uploadsBlocked: false };
  if (atLeast(STORAGE_WARN_PERCENT)) return { percentUsed, level: "warning_80", uploadsBlocked: false };
  return { percentUsed, level: "ok", uploadsBlocked: false };
}

export function isDerivedPreviewKey(storageKey: string): boolean {
  const normalized = storageKey.replace(/^\/+/, "");
  return (
    normalized.startsWith("previews/") ||
    normalized.includes("/previews/")
  );
}

export const createResourceSchema = z.object({
  title: z.string().trim().min(1).max(160),
  category: z.enum(RESOURCE_CATEGORIES).default("editing_kit"),
  kind: z.enum(["logo", "caption_preset", "font", "lut", "audio", "video", "file"]).default("file"),
  fileName: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1).max(500),
  sizeBytes: z.number().int().min(0).default(0),
});

export const createGuideSchema = z.object({
  title: z.string().trim().min(1).max(160),
  category: z.enum(GUIDE_CATEGORIES).default("editing"),
  isRequired: z.boolean().default(false),
  bodyMarkdown: z.string().max(100_000).default(""),
});

export const updateGuideSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  category: z.enum(GUIDE_CATEGORIES).optional(),
  isRequired: z.boolean().optional(),
  bodyMarkdown: z.string().max(100_000).optional(),
});

export const createInvoiceSchema = z.object({
  amountCents: z.number().int().positive(),
  currency: z.string().trim().min(3).max(8).default("USD"),
  provider: z.enum(BILLING_PROVIDERS).default("manual"),
  dueAt: z.string().datetime().optional(),
});

const instant = z.string().datetime({ offset: true });
const untilNow = (value: string) => new Date(value).getTime() <= Date.now();
export const MAX_GRACE_DAYS = 60;

/** A platform admin's commands on one invoice (B7-PLAN §5.1). The amount is always the invoice's own. */
export const recordPaymentSchema = z.object({
  method: z.enum(INVOICE_PAYMENT_METHODS).exclude(["provider"]),
  reference: text(PAYMENT_REFERENCE_LENGTH).optional(),
  paidAt: instant.refine(untilNow, "A payment cannot be recorded before it is made.").optional(),
});
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

export const voidInvoiceSchema = z.object({ reason: text(VOID_REASON_LENGTH) });
export type VoidInvoiceInput = z.infer<typeof voidInvoiceSchema>;

export const extendGraceSchema = z.object({
  until: instant.refine(
    (value) => new Date(value).getTime() <= Date.now() + MAX_GRACE_DAYS * 86_400_000,
    `Grace can be extended by at most ${MAX_GRACE_DAYS} days from today.`,
  ),
});
export type ExtendGraceInput = z.infer<typeof extendGraceSchema>;

export const recordSetupFeeSchema = z.object({
  status: z.enum(["paid", "waived"]),
  reference: text(PAYMENT_REFERENCE_LENGTH).optional(),
  expectedRowVersion: expectedRowVersionSchema,
});
export type RecordSetupFeeInput = z.infer<typeof recordSetupFeeSchema>;

/** The owner paying for the plan: the amount comes from the plan, never the client. */
export const planCheckoutSchema = z.object({
  provider: z.enum(BILLING_PROVIDERS).default("manual"),
});

/**
 * The owner buying extra storage. The server prices it from the plan, and the
 * capacity is granted by the payment webhook, never by the request.
 */
export const purchaseStorageSchema = z.object({
  gigabytes: z.number().int().min(1).max(1000),
  provider: z.enum(BILLING_PROVIDERS).default("manual"),
});

export const billingWebhookSchema = z.object({
  eventId: z.string().trim().min(1).max(160),
  eventType: z.enum([
    "invoice.payment_failed",
    "invoice.paid",
    "subscription.overage_enabled",
    "subscription.overage_disabled",
  ]),
  workspaceId: z.string().trim().min(1),
  invoiceId: z.string().trim().min(1).optional(),
  /** What the provider collected; `invoice.paid` must carry both. */
  amountCents: z.number().int().min(0).optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  /** When the event happened at the provider; subscription toggles must carry it. */
  occurredAt: z.string().datetime({ offset: true }).optional(),
});

export function canManageBilling(role: WorkspaceRole | null | undefined): boolean {
  return role === "agency_owner";
}
