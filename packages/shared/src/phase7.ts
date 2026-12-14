import { z } from "zod";
import type { WorkspaceRole } from "./roles.js";

export const BYTES_PER_GB_DECIMAL = 1_000_000_000;
export const STORAGE_WARN_PERCENT = 80;
export const STORAGE_SOFT_LIMIT_PERCENT = 100;
export const STORAGE_HARD_BLOCK_PERCENT = 110;
export const GRACE_PERIOD_DAYS = 7;

export const BILLING_PROVIDERS = ["stripe", "razorpay", "manual"] as const;
export type BillingProviderName = (typeof BILLING_PROVIDERS)[number];

export const INVOICE_STATUSES = ["open", "overdue", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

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

export type StorageQuotaLevel = "ok" | "warning_80" | "limit_100" | "blocked_110";

export function computeStorageQuotaState(params: {
  billedBytes: number;
  quotaBytes: number;
  overageEnabled: boolean;
}): {
  percentUsed: number;
  level: StorageQuotaLevel;
  uploadsBlocked: boolean;
} {
  const safeQuota = Math.max(1, params.quotaBytes);
  const percentUsed = Math.round((params.billedBytes / safeQuota) * 100);
  if (percentUsed >= STORAGE_HARD_BLOCK_PERCENT) {
    return {
      percentUsed,
      level: "blocked_110",
      uploadsBlocked: !params.overageEnabled,
    };
  }
  if (percentUsed >= STORAGE_SOFT_LIMIT_PERCENT) {
    return { percentUsed, level: "limit_100", uploadsBlocked: false };
  }
  if (percentUsed >= STORAGE_WARN_PERCENT) {
    return { percentUsed, level: "warning_80", uploadsBlocked: false };
  }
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

/** The owner paying for the plan: the amount comes from the plan, never the client. */
export const planCheckoutSchema = z.object({
  provider: z.enum(BILLING_PROVIDERS).default("manual"),
});

/**
 * Storage purchase request.
 *
 * The amount is supplied by the caller because commercial pricing is not
 * published yet; the server only validates the capacity and records the
 * invoice. Capacity is granted by the payment webhook, never by the request.
 */
export const purchaseStorageSchema = z.object({
  gigabytes: z.number().int().min(1).max(100_000),
  amountCents: z.number().int().positive(),
  currency: z.string().trim().min(3).max(8).default("USD"),
  provider: z.enum(BILLING_PROVIDERS).default("manual"),
});

export const billingWebhookSchema = z.object({
  eventId: z.string().trim().min(1).max(160),
  eventType: z.enum([
    "invoice.payment_failed",
    "invoice.paid",
    "subscription.overage_enabled",
    "subscription.overage_disabled",
    "subscription.storage_purchased",
  ]),
  workspaceId: z.string().trim().min(1),
  invoiceId: z.string().trim().min(1).optional(),
  amountCents: z.number().int().min(0).optional(),
  gigabytes: z.number().int().min(0).optional(),
});

export function canManageBilling(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner";
}

export function canManageLibrary(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner" || role === "project_manager";
}

export function canAuthorGuides(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return isPlatformAdmin || role === "agency_owner" || role === "project_manager";
}

export function canClaimProject(
  role: WorkspaceRole | null | undefined,
  isPlatformAdmin = false,
): boolean {
  return (
    isPlatformAdmin ||
    role === "agency_owner" ||
    role === "project_manager" ||
    role === "editor" ||
    role === "scriptwriter"
  );
}
