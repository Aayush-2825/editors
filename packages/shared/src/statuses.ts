import { z } from "zod";

/** Decimal GB matching Cloudflare R2 billing (1 GB = 1,000,000,000 bytes). */
export const BYTES_PER_GB = 1_000_000_000;
export const DEFAULT_STORAGE_QUOTA_GB = 500;
export const DEFAULT_STORAGE_QUOTA_BYTES = DEFAULT_STORAGE_QUOTA_GB * BYTES_PER_GB;
export const DEFAULT_BURST_PERCENT = 10;

/**
 * Workspace billing states (ARCHITECTURE §7.1, §4.4). `past_due` stays writable;
 * `read_only` applies the §5.7 allowlist; `suspended` blocks everything.
 * Must equal `WORKSPACE_BILLING_STATES` in `@repo/domain` (alignment test there).
 */
export const WORKSPACE_STATUSES = ["active", "past_due", "read_only", "suspended"] as const;
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];
export const workspaceStatusSchema = z.enum(WORKSPACE_STATUSES);

/** Who locked a `read_only` workspace: the grace period, or a platform admin. */
export const WORKSPACE_LOCK_SOURCES = ["overdue", "admin"] as const;
export type WorkspaceLockSource = (typeof WORKSPACE_LOCK_SOURCES)[number];

export const SETUP_FEE_STATUSES = ["pending", "paid", "waived"] as const;
export type SetupFeeStatus = (typeof SETUP_FEE_STATUSES)[number];
export const setupFeeStatusSchema = z.enum(SETUP_FEE_STATUSES);

export const INVITATION_STATUSES = [
  "pending",
  "accepted",
  "rejected",
  "canceled",
] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];
export const invitationStatusSchema = z.enum(INVITATION_STATUSES);

export const CONSENT_TYPES = [
  "terms_of_service",
  "privacy_policy",
  "dpdp_processing",
  "marketing_email",
  "reply_notifications",
] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];
export const consentTypeSchema = z.enum(CONSENT_TYPES);

const WRITABLE_WORKSPACE_STATUSES: readonly WorkspaceStatus[] = ["active", "past_due"];
const READABLE_WORKSPACE_STATUSES: readonly WorkspaceStatus[] = [
  "active",
  "past_due",
  "read_only",
];

/** Writes are allowed (`active`, `past_due`). `read_only` allows only the §5.7 allowlist. */
export function isWorkspaceWritable(status: WorkspaceStatus): boolean {
  return WRITABLE_WORKSPACE_STATUSES.includes(status);
}

/** Members can still read and play back (everything except `suspended`). */
export function isWorkspaceReadable(status: WorkspaceStatus): boolean {
  return READABLE_WORKSPACE_STATUSES.includes(status);
}

/** `expectedRowVersion` on every state command (ARCHITECTURE §6.6). */
export const expectedRowVersionSchema = z.number().int().min(0);
