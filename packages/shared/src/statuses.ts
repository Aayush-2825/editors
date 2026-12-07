import { z } from "zod";

/** Decimal GB matching Cloudflare R2 billing (1 GB = 1,000,000,000 bytes). */
export const BYTES_PER_GB = 1_000_000_000;
export const DEFAULT_STORAGE_QUOTA_GB = 500;
export const DEFAULT_STORAGE_QUOTA_BYTES = DEFAULT_STORAGE_QUOTA_GB * BYTES_PER_GB;
export const DEFAULT_BURST_PERCENT = 10;

export const WORKSPACE_STATUSES = ["active", "read_only", "suspended"] as const;
export type WorkspaceStatus = (typeof WORKSPACE_STATUSES)[number];
export const workspaceStatusSchema = z.enum(WORKSPACE_STATUSES);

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

export function isWorkspaceWritable(status: WorkspaceStatus): boolean {
  return status === "active";
}

export function isWorkspaceReadable(status: WorkspaceStatus): boolean {
  return status === "active" || status === "read_only";
}
