import { z } from "zod";
import { text } from "./input.js";
import { pageQuerySchema } from "./pagination.js";
import {
  defaultEmploymentTypeForRole,
  employmentTypeSchema,
  tenantRoleSchema,
  workspaceRoleSchema,
} from "./roles.js";
import {
  consentTypeSchema,
  DEFAULT_BURST_PERCENT,
  DEFAULT_STORAGE_QUOTA_BYTES,
  expectedRowVersionSchema,
  invitationStatusSchema,
  setupFeeStatusSchema,
  workspaceStatusSchema,
} from "./statuses.js";
import { workspaceSlugSchema } from "./tenants.js";

export const workspacePlanConfigSchema = z.object({
  tierName: z.string().min(1).max(60).default("standard"),
  storageQuotaBytes: z.number().int().positive().default(DEFAULT_STORAGE_QUOTA_BYTES),
  burstPercent: z.number().int().min(0).max(100).default(DEFAULT_BURST_PERCENT),
  overageEnabled: z.boolean().default(false),
  /** What the owner pays per invoice. Unset until the platform prices the plan. */
  priceCents: z.number().int().positive().max(100_000_000).optional(),
  currency: z.string().trim().min(3).max(8).optional(),
  /** Monthly price of one GB held above the allowance; `storagePricePerGbCents` buys space once. */
  overagePricePerGbCents: z.number().int().positive().max(100_000).optional(),
  setupFeeCents: z.number().int().positive().max(100_000_000).optional(),
  /** What one extra GB of storage costs. Unset until the platform prices it. */
  storagePricePerGbCents: z.number().int().positive().max(100_000).optional(),
});

export type WorkspacePlanConfig = z.infer<typeof workspacePlanConfigSchema>;

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: workspaceSlugSchema,
  ownerEmail: z.string().trim().toLowerCase().email(),
  ownerName: z.string().trim().min(1).max(100),
  setupFeeStatus: setupFeeStatusSchema.default("pending"),
  payoutsEnabled: z.boolean().default(false),
  planConfig: workspacePlanConfigSchema.optional(),
});

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

export const updateWorkspaceStatusSchema = z.object({
  status: workspaceStatusSchema,
  expectedRowVersion: expectedRowVersionSchema,
  /** Required for a direct lock (`admin_lock`); audited for every change. */
  reason: z.string().trim().max(500).optional(),
});

export type UpdateWorkspaceStatusInput = z.infer<typeof updateWorkspaceStatusSchema>;

/** The platform console's lists of workspaces; `search` is part of the name or the slug. */
export const platformWorkspacesQuerySchema = pageQuerySchema.extend({
  search: text(120).optional(),
  status: workspaceStatusSchema.optional(),
});

export const invitationInputSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    role: tenantRoleSchema,
    employmentType: employmentTypeSchema.optional(),
    clientId: z.string().trim().min(1).optional(),
    projectIds: z.array(z.string().trim().min(1)).optional(),
    callbackURL: z.string().url().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.role === "client_reviewer" && !data.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId is required when inviting a client_reviewer.",
      });
    }
    if (data.role !== "client_reviewer" && data.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId can only be attached to client_reviewer invitations.",
      });
    }
  })
  .transform((data) => ({
    ...data,
    employmentType: data.employmentType ?? defaultEmploymentTypeForRole(data.role),
  }));

export type InvitationInput = z.input<typeof invitationInputSchema>;
export type ParsedInvitationInput = z.output<typeof invitationInputSchema>;

/**
 * Codes the invitation endpoints answer with (A9.1): a 409 on accept or cancel when the
 * invitation is no longer pending, and a 409 on accept (and on send) when the account already belongs, and a 409 on send when a parallel send for the same address won twice.
 * Both web and API use these names; the web shows fixed copy for them.
 */
export const INVITATION_CONFLICT_CODES = [
  "INVITATION_NOT_PENDING",
  "ALREADY_WORKSPACE_MEMBER",
  "INVITATION_SEND_CONFLICT",
] as const;
export type InvitationConflictCode = (typeof INVITATION_CONFLICT_CODES)[number];
export const invitationConflictCodeSchema = z.enum(INVITATION_CONFLICT_CODES);

export const acceptInvitationSchema = z.object({
  invitationId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(100).optional(),
  password: z.string().min(12).max(256).optional(),
});

export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

export const roleUpdateSchema = z
  .object({
    role: tenantRoleSchema,
    employmentType: employmentTypeSchema.optional(),
    clientId: z.string().trim().min(1).nullable().optional(),
    projectIds: z.array(z.string().trim().min(1)).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.role === "client_reviewer" && !data.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId is required when assigning the client_reviewer role.",
      });
    }
    if (data.role !== "client_reviewer" && data.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId must be null or omitted for non-client roles.",
      });
    }
  });

export type RoleUpdateInput = z.infer<typeof roleUpdateSchema>;

export const createClientSchema = z.object({
  name: z.string().trim().min(1).max(120),
  company: z.string().trim().max(120).optional(),
  contactEmail: z.string().trim().toLowerCase().email().optional(),
});

export type CreateClientInput = z.infer<typeof createClientSchema>;

export const consentRecordSchema = z.object({
  consentType: consentTypeSchema,
  granted: z.boolean(),
  policyVersion: z.string().trim().min(1).max(40),
});

export type ConsentRecordInput = z.infer<typeof consentRecordSchema>;

export const gdprDeleteResultSchema = z.object({
  userId: z.string(),
  anonymized: z.boolean(),
  anonymizedEmail: z.string(),
  revokedSessions: z.number().int().nonnegative(),
  deletedAccounts: z.number().int().nonnegative(),
  deletedTwoFactor: z.boolean(),
  completedAt: z.string(),
});

export type GdprDeleteResult = z.infer<typeof gdprDeleteResultSchema>;

export const gdprExportPayloadSchema = z.object({
  exportedAt: z.string(),
  user: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
    twoFactorEnabled: z.boolean(),
    isPlatformAdmin: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  memberships: z.array(
    z.object({
      id: z.string(),
      workspaceId: z.string(),
      workspaceName: z.string(),
      workspaceSlug: z.string(),
      role: tenantRoleSchema,
      employmentType: employmentTypeSchema,
      clientId: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
  consents: z.array(
    z.object({
      id: z.string(),
      consentType: consentTypeSchema,
      granted: z.boolean(),
      policyVersion: z.string(),
      workspaceId: z.string().nullable(),
      recordedAt: z.string(),
    }),
  ),
  recentAuditLogs: z.array(
    z.object({
      id: z.string(),
      action: z.string(),
      workspaceId: z.string().nullable(),
      targetType: z.string().nullable(),
      targetId: z.string().nullable(),
      createdAt: z.string(),
    }),
  ),
});

export type GdprExportPayload = z.infer<typeof gdprExportPayloadSchema>;

export const auditLogEntrySchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  actorUserId: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  /** Who did it. `platform`: the console, whose people are not named here. `system`: no one, `id` says what caused it. */
  actor: z.object({
    kind: z.enum(["member", "client", "guest", "system", "platform"]),
    id: z.string().nullable(),
    name: z.string().nullable(),
  }),
  /** What it was done to. A name is `null` when the thing is gone and the entry did not note it. */
  target: z.object({
    type: z.string(),
    id: z.string(),
    name: z.string().nullable(),
    projectId: z.string().nullable(),
    projectName: z.string().nullable(),
    deliverableId: z.string().nullable(),
    versionId: z.string().nullable(),
  }),
  change: z.object({ from: z.union([z.string(), z.boolean()]), to: z.union([z.string(), z.boolean()]) }).nullable(),
});

export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;
export type AuditActor = AuditLogEntry["actor"];
export type AuditTarget = AuditLogEntry["target"];
export type AuditChange = NonNullable<AuditLogEntry["change"]>;

export const workspaceSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: workspaceStatusSchema,
  setupFeeStatus: setupFeeStatusSchema,
  payoutsEnabled: z.boolean(),
  planConfig: workspacePlanConfigSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;

export const invitationSummarySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  email: z.string(),
  role: tenantRoleSchema,
  employmentType: employmentTypeSchema,
  clientId: z.string().nullable(),
  projectIds: z.array(z.string()),
  status: invitationStatusSchema,
  expiresAt: z.string(),
  inviterId: z.string(),
  createdAt: z.string(),
});

export type InvitationSummary = z.infer<typeof invitationSummarySchema>;

export const currentActorSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  isPlatformAdmin: z.boolean(),
  twoFactorEnabled: z.boolean(),
  workspaceId: z.string().nullable(),
  workspaceSlug: z.string().nullable(),
  workspaceStatus: workspaceStatusSchema.nullable(),
  role: workspaceRoleSchema.nullable(),
  clientId: z.string().nullable(),
});

export type CurrentActor = z.infer<typeof currentActorSchema>;

export type AuthEmailType =
  | "verification"
  | "password_reset"
  | "workspace_invitation"
  | "two_factor_otp"
  | "email_change_confirmation"
  | "magic_link"
  | "email_otp";

export const authMethodsSummarySchema = z.object({
  emailPassword: z.boolean(),
  magicLink: z.boolean(),
  emailOtp: z.boolean(),
  social: z.object({
    google: z.boolean(),
    github: z.boolean(),
  }),
});

export type AuthMethodsSummary = z.infer<typeof authMethodsSummarySchema>;

export interface AuthEmailPayload {
  type: AuthEmailType;
  to: string;
  subject: string;
  url?: string;
  token?: string;
  otp?: string;
  workspaceId?: string;
  workspaceName?: string;
  workspaceSlug?: string;
  inviterName?: string;
  invitationId?: string;
  role?: string;
  recipientName?: string;
}
