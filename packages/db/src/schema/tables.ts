import {
  DEFAULT_BURST_PERCENT,
  DEFAULT_STORAGE_QUOTA_BYTES,
  PAYOUT_REQUEST_STATUSES,
  WORKSPACE_STATUSES,
  type AccessRequestStatus,
  type ConsentType,
  type CustomFieldType,
  type EmploymentType,
  type InvitationStatus,
  type LedgerEntryType,
  type NormalizedAnnotationElement,
  type PayoutRateMode,
  type PayoutRequestStatus,
  type ProjectStatus,
  type PuckDashboardLayout,
  type ReviewDecision,
  type SetupFeeStatus,
  type ShareLinkMode,
  type ShareLinkScope,
  type TaskPriority,
  type TenantRole,
  type UploadReservationStatus,
  type VideoAssetKind,
  type VideoTranscodeStatus,
  type WorkflowSystemCategory,
  type WorkspacePlanConfig,
  type WorkspaceStatus,
  type BillingProviderName,
  type CommentVisibility,
  type ChannelKind,
  type GuideCategory,
  type InvoiceStatus,
  type MessageAttachment,
  type NotificationType,
  type ResourceCategory,
  type ScriptApprovalStatus,
  type ScriptVersionReason,
  type ScriptVisibility,
} from "@repo/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Optimistic locking and per-resource event order (ARCHITECTURE §6.6) for every
 * stateful table. Only `updateVersioned` in the scoped repository bumps them.
 */
const versionColumns = () => ({
  rowVersion: integer("row_version").notNull().default(0),
  eventSeq: integer("event_seq").notNull().default(0),
});

/** `column IN (...)` over a shared status list, so the database and the domain agree. */
const oneOf = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value.replace(/'/g, "''")}'`).join(", "));

export const DEFAULT_PLAN_CONFIG: WorkspacePlanConfig = {
  tierName: "standard",
  storageQuotaBytes: DEFAULT_STORAGE_QUOTA_BYTES,
  burstPercent: DEFAULT_BURST_PERCENT,
  overageEnabled: false,
};

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("users_is_platform_admin_idx").on(table.isPlatformAdmin)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    activeOrganizationId: text("active_organization_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sessions_user_id_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("accounts_user_id_idx").on(table.userId),
    uniqueIndex("accounts_provider_account_uidx").on(table.providerId, table.accountId),
  ],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("verifications_identifier_idx").on(table.identifier)],
);

export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verified: boolean("verified").notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (table) => [
    index("two_factor_user_id_idx").on(table.userId),
    index("two_factor_secret_idx").on(table.secret),
  ],
);

export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    logo: text("logo"),
    metadata: text("metadata"),
    status: text("status").$type<WorkspaceStatus>().notNull().default("active"),
    planConfig: jsonb("plan_config")
      .$type<WorkspacePlanConfig>()
      .notNull()
      .default(DEFAULT_PLAN_CONFIG),
    setupFeeStatus: text("setup_fee_status")
      .$type<SetupFeeStatus>()
      .notNull()
      .default("pending"),
    payoutsEnabled: boolean("payouts_enabled").notNull().default(false),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("workspaces_status_idx").on(table.status),
    check("workspaces_status_check", sql`${table.status} IN (${oneOf(WORKSPACE_STATUSES)})`),
  ],
);

export const clients = pgTable(
  "clients",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    company: text("company"),
    contactEmail: text("contact_email"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("clients_workspace_id_idx").on(table.workspaceId)],
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<TenantRole>().notNull().default("editor"),
    employmentType: text("employment_type")
      .$type<EmploymentType>()
      .notNull()
      .default("in_house"),
    clientId: text("client_id").references(() => clients.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_members_workspace_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
    index("workspace_members_user_id_idx").on(table.userId),
    index("workspace_members_client_id_idx").on(table.clientId),
  ],
);

export const clientProjectAccess = pgTable(
  "client_project_access",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => workspaceMembers.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("client_project_access_member_project_uidx").on(
      table.workspaceId,
      table.memberId,
      table.projectId,
    ),
    index("client_project_access_workspace_client_idx").on(
      table.workspaceId,
      table.clientId,
    ),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").$type<TenantRole>().notNull(),
    status: text("status").$type<InvitationStatus>().notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    employmentType: text("employment_type")
      .$type<EmploymentType>()
      .notNull()
      .default("in_house"),
    clientId: text("client_id").references(() => clients.id, { onDelete: "set null" }),
    projectIds: jsonb("project_ids").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("invitations_workspace_email_idx").on(table.workspaceId, table.email),
    index("invitations_status_idx").on(table.status),
  ],
);

export const accessRequests = pgTable(
  "access_requests",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    agencyName: text("agency_name").notNull(),
    teamSize: text("team_size").notNull().default("2-10"),
    buyingRoute: text("buying_route").notNull().default("agency"),
    status: text("status").$type<AccessRequestStatus>().notNull().default("pending"),
    message: text("message"),
    reviewNote: text("review_note"),
    reviewedByUserId: text("reviewed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    source: text("source").notNull().default("marketing"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("access_requests_status_created_idx").on(table.status, table.createdAt),
    index("access_requests_email_idx").on(table.email),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_logs_workspace_created_idx").on(table.workspaceId, table.createdAt),
    index("audit_logs_actor_created_idx").on(table.actorUserId, table.createdAt),
    index("audit_logs_action_idx").on(table.action),
  ],
);

export const consentRecords = pgTable(
  "consent_records",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    consentType: text("consent_type").$type<ConsentType>().notNull(),
    granted: boolean("granted").notNull(),
    policyVersion: text("policy_version").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("consent_records_user_type_idx").on(table.userId, table.consentType),
    index("consent_records_workspace_idx").on(table.workspaceId),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    clientId: text("client_id").references(() => clients.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").$type<ProjectStatus>().notNull().default("active"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("projects_workspace_updated_idx").on(table.workspaceId, table.updatedAt),
    index("projects_workspace_client_idx").on(table.workspaceId, table.clientId),
    index("projects_workspace_status_idx").on(table.workspaceId, table.status),
  ],
);

export const workflowStatuses = pgTable(
  "workflow_statuses",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    systemCategory: text("system_category").$type<WorkflowSystemCategory>().notNull(),
    color: text("color").notNull().default("#6b7280"),
    position: integer("position").notNull().default(0),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("workflow_statuses_workspace_position_idx").on(
      table.workspaceId,
      table.position,
    ),
    index("workflow_statuses_workspace_category_idx").on(
      table.workspaceId,
      table.systemCategory,
    ),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    statusId: text("status_id")
      .notNull()
      .references(() => workflowStatuses.id, { onDelete: "restrict" }),
    assigneeId: text("assignee_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    description: text("description"),
    priority: text("priority").$type<TaskPriority>().notNull().default("medium"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    position: integer("position").notNull().default(0),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("tasks_workspace_status_due_idx").on(
      table.workspaceId,
      table.statusId,
      table.dueAt,
    ),
    index("tasks_workspace_assignee_status_idx").on(
      table.workspaceId,
      table.assigneeId,
      table.statusId,
    ),
    index("tasks_workspace_project_updated_idx").on(
      table.workspaceId,
      table.projectId,
      table.updatedAt,
    ),
    index("tasks_workspace_status_position_idx").on(
      table.workspaceId,
      table.statusId,
      table.position,
    ),
  ],
);

export const customFieldDefinitions = pgTable(
  "custom_field_definitions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    key: text("key").notNull(),
    fieldType: text("field_type").$type<CustomFieldType>().notNull(),
    options: jsonb("options").$type<string[]>().notNull().default([]),
    isRequired: boolean("is_required").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("custom_field_definitions_workspace_key_uidx").on(
      table.workspaceId,
      table.key,
    ),
  ],
);

export const customFieldValues = pgTable(
  "custom_field_values",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    fieldDefinitionId: text("field_definition_id")
      .notNull()
      .references(() => customFieldDefinitions.id, { onDelete: "cascade" }),
    value: jsonb("value").$type<string | number | boolean | null>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("custom_field_values_task_field_uidx").on(
      table.workspaceId,
      table.taskId,
      table.fieldDefinitionId,
    ),
  ],
);

export const projectFolders = pgTable(
  "project_folders",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_folders_project_name_uidx").on(
      table.workspaceId,
      table.projectId,
      table.name,
    ),
  ],
);

export const projectMemberAssignments = pgTable(
  "project_member_assignments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => workspaceMembers.id, { onDelete: "cascade" }),
    folderName: text("folder_name"),
    assignedById: text("assigned_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("project_member_assignments_project_idx").on(
      table.workspaceId,
      table.projectId,
      table.memberId,
    ),
  ],
);

export const videoAssets = pgTable(
  "video_assets",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    assetKind: text("asset_kind")
      .$type<VideoAssetKind>()
      .notNull()
      .default("edit"),
    folderName: text("folder_name"),
    isClientVisible: boolean("is_client_visible").notNull().default(false),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("video_assets_workspace_project_updated_idx").on(
      table.workspaceId,
      table.projectId,
      table.updatedAt,
    ),
    index("video_assets_workspace_folder_idx").on(
      table.workspaceId,
      table.folderName,
    ),
  ],
);

export const videoVersions = pgTable(
  "video_versions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => videoAssets.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    originalObjectKey: text("original_object_key").notNull(),
    hlsMasterKey: text("hls_master_key"),
    posterKey: text("poster_key"),
    vttSpriteKey: text("vtt_sprite_key"),
    fileSizeBytes: bigint("file_size_bytes", { mode: "number" })
      .notNull()
      .default(0),
    durationMs: integer("duration_ms"),
    fps: integer("fps"),
    width: integer("width"),
    height: integer("height"),
    transcodeStatus: text("transcode_status")
      .$type<VideoTranscodeStatus>()
      .notNull()
      .default("uploading"),
    transcodeError: text("transcode_error"),
    isClientVisible: boolean("is_client_visible").notNull().default(false),
    clientDownloadEnabled: boolean("client_download_enabled").notNull().default(false),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("video_versions_asset_version_uidx").on(
      table.workspaceId,
      table.assetId,
      table.versionNumber,
    ),
    index("video_versions_workspace_status_idx").on(
      table.workspaceId,
      table.transcodeStatus,
    ),
  ],
);

export const uploadReservations = pgTable(
  "upload_reservations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .references(() => videoAssets.id, { onDelete: "cascade" }),
    versionId: text("version_id")
      .notNull()
      .references(() => videoVersions.id, { onDelete: "cascade" }),
    uploadId: text("upload_id").notNull(),
    objectKey: text("object_key").notNull(),
    reservedBytes: bigint("reserved_bytes", { mode: "number" }).notNull(),
    actualBytes: bigint("actual_bytes", { mode: "number" }),
    status: text("status")
      .$type<UploadReservationStatus>()
      .notNull()
      .default("reserved"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("upload_reservations_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.expiresAt,
    ),
  ],
);

export const videoComments = pgTable(
  "video_comments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    versionId: text("version_id")
      .notNull()
      .references(() => videoVersions.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    authorUserId: text("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    guestName: text("guest_name"),
    guestEmail: text("guest_email"),
    timestampMs: integer("timestamp_ms").notNull().default(0),
    frameNumber: integer("frame_number").notNull().default(0),
    body: text("body").notNull(),
    visibility: text("visibility")
      .$type<CommentVisibility>()
      .notNull()
      .default("internal"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("video_comments_workspace_version_ts_idx").on(
      table.workspaceId,
      table.versionId,
      table.timestampMs,
    ),
  ],
);

export const videoAnnotations = pgTable(
  "video_annotations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    versionId: text("version_id")
      .notNull()
      .references(() => videoVersions.id, { onDelete: "cascade" }),
    commentId: text("comment_id").references(() => videoComments.id, {
      onDelete: "cascade",
    }),
    authorUserId: text("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    timestampMs: integer("timestamp_ms").notNull().default(0),
    frameNumber: integer("frame_number").notNull().default(0),
    aspectRatio: text("aspect_ratio").notNull().default("16:9"),
    elements: jsonb("elements")
      .$type<NormalizedAnnotationElement[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("video_annotations_workspace_version_ts_idx").on(
      table.workspaceId,
      table.versionId,
      table.timestampMs,
    ),
  ],
);

export const videoApprovals = pgTable(
  "video_approvals",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    versionId: text("version_id")
      .notNull()
      .references(() => videoVersions.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    guestName: text("guest_name"),
    guestEmail: text("guest_email"),
    decision: text("decision").$type<ReviewDecision>().notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("video_approvals_workspace_version_idx").on(
      table.workspaceId,
      table.versionId,
      table.createdAt,
    ),
  ],
);

export const shareLinks = pgTable(
  "share_links",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    scope: text("scope").$type<ShareLinkScope>().notNull(),
    mode: text("mode").$type<ShareLinkMode>().notNull().default("review"),
    assetId: text("asset_id").references(() => videoAssets.id, {
      onDelete: "cascade",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    folderName: text("folder_name"),
    passcodeHash: text("passcode_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    canComment: boolean("can_comment").notNull().default(true),
    canApprove: boolean("can_approve").notNull().default(true),
    canDownload: boolean("can_download").notNull().default(false),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("share_links_workspace_asset_idx").on(table.workspaceId, table.assetId),
    index("share_links_workspace_project_idx").on(
      table.workspaceId,
      table.projectId,
    ),
  ],
);

export const editorCompensationProfiles = pgTable(
  "editor_compensation_profiles",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    rateMode: text("rate_mode")
      .$type<PayoutRateMode>()
      .notNull()
      .default("per_approved_task"),
    rateCents: integer("rate_cents").notNull().default(0),
    currency: text("currency").notNull().default("USD"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("editor_comp_profiles_ws_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
  ],
);

export const editorLedgerEntries = pgTable(
  "editor_ledger_entries",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    editorUserId: text("editor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    entryType: text("entry_type").$type<LedgerEntryType>().notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    note: text("note").notNull(),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("editor_ledger_earning_task_uidx")
      .on(table.workspaceId, table.taskId, table.editorUserId)
      .where(sql`${table.entryType} = 'earning' AND ${table.taskId} IS NOT NULL`),
    index("editor_ledger_ws_editor_created_idx").on(
      table.workspaceId,
      table.editorUserId,
      table.createdAt,
    ),
  ],
);

export const payoutRequests = pgTable(
  "payout_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    editorUserId: text("editor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    payoutMethod: text("payout_method").notNull(),
    payoutDetails: text("payout_details").notNull(),
    status: text("status")
      .$type<PayoutRequestStatus>()
      .notNull()
      .default("pending"),
    externalReference: text("external_reference"),
    note: text("note"),
    reviewedById: text("reviewed_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    /** D13: settled by the requester as the workspace's only owner (audited). */
    selfSettled: boolean("self_settled").notNull().default(false),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("payout_requests_ws_editor_status_idx").on(
      table.workspaceId,
      table.editorUserId,
      table.status,
    ),
    check(
      "payout_requests_status_check",
      sql`${table.status} IN (${oneOf(PAYOUT_REQUEST_STATUSES)})`,
    ),
  ],
);

export const dashboardLayouts = pgTable(
  "dashboard_layouts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    layout: jsonb("layout").$type<PuckDashboardLayout>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("dashboard_layouts_ws_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
  ],
);

export const channels = pgTable(
  "channels",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ChannelKind>().notNull(),
    name: text("name").notNull(),
    description: text("description"),
    isArchived: boolean("is_archived").notNull().default(false),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("channels_ws_kind_idx").on(table.workspaceId, table.kind),
    index("channels_ws_project_idx").on(table.workspaceId, table.projectId),
  ],
);

export const channelMembers = pgTable(
  "channel_members",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("channel_members_channel_user_uidx").on(
      table.channelId,
      table.userId,
    ),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    threadParentId: text("thread_parent_id"),
    body: text("body").notNull(),
    attachments: jsonb("attachments")
      .$type<MessageAttachment[]>()
      .notNull()
      .default([]),
    isPinned: boolean("is_pinned").notNull().default(false),
    pinnedByUserId: text("pinned_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("messages_channel_created_idx").on(
      table.channelId,
      table.createdAt,
    ),
    index("messages_ws_created_idx").on(table.workspaceId, table.createdAt),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<NotificationType>().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    linkUrl: text("link_url"),
    isRead: boolean("is_read").notNull().default(false),
    readAt: timestamp("read_at", { withTimezone: true }),
    emailSentAt: timestamp("email_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("notifications_ws_user_read_idx").on(
      table.workspaceId,
      table.userId,
      table.isRead,
      table.createdAt,
    ),
  ],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emailApprovals: boolean("email_approvals").notNull().default(true),
    emailMentions: boolean("email_mentions").notNull().default(true),
    emailDailyDigest: boolean("email_daily_digest").notNull().default(true),
    quietHoursStart: integer("quiet_hours_start"),
    quietHoursEnd: integer("quiet_hours_end"),
    unsubscribeToken: text("unsubscribe_token").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("notification_prefs_ws_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
  ],
);

export const messageReactions = pgTable(
  "message_reactions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("message_reactions_msg_user_emoji_uidx").on(
      table.messageId,
      table.userId,
      table.emoji,
    ),
    index("message_reactions_msg_idx").on(table.messageId),
  ],
);

export const scripts = pgTable(
  "scripts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    visibility: text("visibility").$type<ScriptVisibility>().notNull().default("workspace"),
    approvalStatus: text("approval_status")
      .$type<ScriptApprovalStatus>()
      .notNull()
      .default("draft"),
    yjsState: text("yjs_state"),
    plainText: text("plain_text").notNull().default(""),
    allowedUserIds: jsonb("allowed_user_ids").$type<string[]>().notNull().default([]),
    convertedProjectId: text("converted_project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("scripts_ws_visibility_idx").on(table.workspaceId, table.visibility),
    index("scripts_ws_project_idx").on(table.workspaceId, table.projectId),
  ],
);

export const scriptVersions = pgTable(
  "script_versions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scriptId: text("script_id")
      .notNull()
      .references(() => scripts.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    label: text("label").notNull(),
    reason: text("reason").$type<ScriptVersionReason>().notNull().default("manual"),
    yjsState: text("yjs_state"),
    plainText: text("plain_text").notNull().default(""),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("script_versions_script_idx").on(table.scriptId, table.versionNumber),
  ],
);

export const scriptComments = pgTable(
  "script_comments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scriptId: text("script_id")
      .notNull()
      .references(() => scripts.id, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByUserId: text("resolved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("script_comments_script_block_idx").on(table.scriptId, table.blockId),
  ],
);

export const scriptApprovals = pgTable(
  "script_approvals",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scriptId: text("script_id")
      .notNull()
      .references(() => scripts.id, { onDelete: "cascade" }),
    versionId: text("version_id").references(() => scriptVersions.id, {
      onDelete: "set null",
    }),
    actorUserId: text("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    decision: text("decision").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("script_approvals_script_idx").on(table.scriptId, table.createdAt),
  ],
);

export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("outbox_events_ws_idem_uidx").on(
      table.workspaceId,
      table.idempotencyKey,
    ),
  ],
);

export const storageUsageSnapshots = pgTable(
  "storage_usage_snapshots",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    billedBytes: bigint("billed_bytes", { mode: "number" }).notNull().default(0),
    previewBytes: bigint("preview_bytes", { mode: "number" }).notNull().default(0),
    egressBytes: bigint("egress_bytes", { mode: "number" }).notNull().default(0),
    snapshotDate: text("snapshot_date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("storage_snapshots_ws_date_uidx").on(
      table.workspaceId,
      table.snapshotDate,
    ),
  ],
);

export const billingWebhookEvents = pgTable(
  "billing_webhook_events",
  {
    id: text("id").primaryKey(),
    provider: text("provider").$type<BillingProviderName>().notNull(),
    eventId: text("event_id").notNull().unique(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const workspaceInvoices = pgTable(
  "workspace_invoices",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").$type<BillingProviderName>().notNull().default("manual"),
    externalId: text("external_id"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    status: text("status").$type<InvoiceStatus>().notNull().default("open"),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("workspace_invoices_ws_status_idx").on(table.workspaceId, table.status),
  ],
);

export const workspaceResources = pgTable(
  "workspace_resources",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    category: text("category").$type<ResourceCategory>().notNull().default("editing_kit"),
    kind: text("kind").notNull().default("file"),
    fileName: text("file_name").notNull(),
    url: text("url").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    uploadedByUserId: text("uploaded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("workspace_resources_ws_cat_idx").on(table.workspaceId, table.category),
  ],
);

export const studioGuides = pgTable(
  "studio_guides",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    category: text("category").$type<GuideCategory>().notNull().default("editing"),
    isRequired: boolean("is_required").notNull().default(false),
    bodyMarkdown: text("body_markdown").notNull().default(""),
    authorUserId: text("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("studio_guides_ws_cat_idx").on(table.workspaceId, table.category),
  ],
);

export const guideReads = pgTable(
  "guide_reads",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    guideId: text("guide_id")
      .notNull()
      .references(() => studioGuides.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("guide_reads_guide_user_uidx").on(table.guideId, table.userId),
  ],
);
