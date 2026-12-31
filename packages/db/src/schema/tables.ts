import {
  APPROVAL_RULES,
  CANVAS_COORDINATE_MAX,
  CANVAS_EDGE_LABEL_LENGTH,
  CANVAS_EDGE_STYLES,
  CANVAS_NOTE_LENGTH,
  CANVAS_PIN_SPACES,
  CANVAS_PUBLICATION_SHAPE_KINDS,
  CANVAS_SECTION_SIZE_MAX,
  CANVAS_SECTION_TITLE_LENGTH,
  CANVAS_SHAPE_GEOMETRY_BYTES,
  CANVAS_SIZE_MAX,
  DRAWING_COLORS,
  DRAWING_KINDS,
  DRAWING_POINTS_MAX,
  DRAWING_TEXT_MAX,
  DRAWING_WIDTHS,
  FRAME_DRAWING_BYTES,
  FRAME_DRAWING_ELEMENTS_MAX,
  type CanvasPublicationShapeKind,
  type DrawingColor,
  type DrawingGeometry,
  type DrawingKind,
  type DrawingWidth,
  CANVAS_SIZE_MIN,
  CANVAS_TONES,
  CHANNEL_KINDS,
  CHANNEL_NOTIFY,
  CHAT_REACTION_EMOJIS,
  CLIENT_MESSAGE_ID_LENGTH,
  MESSAGE_BODY_LENGTH,
  MESSAGE_REFERENCES_LIMIT,
  type CanvasEdgeStyle,
  type CanvasItemKind,
  type CanvasPinSpace,
  type CanvasPublishedKind,
  type CanvasTone,
  COMMENT_AUDIENCES,
  DECIDED_BY_KINDS,
  DEFAULT_BURST_PERCENT,
  DEFAULT_STORAGE_QUOTA_BYTES,
  EMAIL_DELIVERY_STATUSES,
  EMAIL_RECIPIENT_KINDS,
  GUEST_CODE_TEMPLATE,
  IDEMPOTENCY_KEY_STATUSES,
  INVOICE_PAYMENT_METHODS,
  BILLING_ADDRESS_LENGTH,
  BILLING_CURRENCIES,
  BILLING_NAME_LENGTH,
  BILLING_TAX_NUMBER_LENGTH,
  INVOICE_KINDS,
  INVOICE_LINE_DESCRIPTION_LENGTH,
  INVOICE_LINE_KINDS,
  INVOICE_NUMBER_LENGTH,
  MAX_PERIOD_DAY,
  MAX_TAX_RATE_BP,
  PAYMENT_ATTEMPT_OUTCOMES,
  PAYMENT_ATTEMPT_STATUSES,
  RESOLUTION_NOTE_LENGTH,
  WEBHOOK_OUTCOME_LENGTH,
  type InvoiceKind,
  type InvoiceLineKind,
  type PaymentAttemptOutcome,
  type PaymentAttemptStatus,
  OUTBOX_EVENT_STATUSES,
  PAYMENT_REFERENCE_LENGTH,
  PAYOUT_RATE_MODES,
  PAYOUT_REQUEST_STATUSES,
  PROCESSING_STATUSES,
  PROJECT_FILE_KINDS,
  PROJECT_FILE_MEDIA_STATUSES,
  REVIEW_DECISION_VALUES,
  REVIEW_REQUEST_STATES,
  REVIEW_REQUEST_STATUS_BEFORE,
  REVIEW_STAGES,
  REVIEW_STATUSES,
  REVIEWER_STATES,
  PASSCODE_ALGOS,
  SCRIPT_BLOCK_ID_LENGTH,
  SCRIPT_HOOK_LENGTH,
  SCRIPT_MAX_DURATION_SECONDS,
  SCRIPT_PLATFORM_LENGTH,
  SCRIPT_PRODUCTION_STATUSES,
  SCRIPT_TEMPLATE_DESCRIPTION_LENGTH,
  SCRIPT_TEMPLATE_NAME_LENGTH,
  SHARE_LINK_LABEL_LENGTH,
  SHARE_LINK_STORED_STATUSES,
  UPLOAD_SESSION_INTENTS,
  UPLOAD_SESSION_STATUSES,
  UUID_TEXT_PATTERN,
  VOID_REASON_LENGTH,
  WORKSPACE_LOCK_SOURCES,
  WORKSPACE_STATUSES,
  STORED_LINK_SCOPES,
  STORYBOARD_ASPECT_RATIOS,
  STORYBOARD_CAPTION_LENGTH,
  STORYBOARD_EXPORT_AUDIENCES,
  STORYBOARD_EXPORT_LAYOUTS,
  STORYBOARD_EXPORT_STATUSES,
  STORYBOARD_IMAGE_MAX_BYTES,
  STORYBOARD_IMAGE_STATUSES,
  STORYBOARD_MAX_DURATION_MS,
  STORYBOARD_NOTES_LENGTH,
  STORYBOARD_SHOT_NUMBER_LENGTH,
  STORYBOARD_TITLE_LENGTH,
  STORYBOARD_VERSION_LABEL_LENGTH,
  type StoryboardAspectRatio,
  type StoryboardExportAudience,
  type StoryboardExportStatus,
  type StoryboardImageStatus,
  TIME_ZONE_LENGTH,
  VIEW_PREFERENCE_BYTES,
  STORED_VIEW_PREFERENCE_SCOPES,
  type StoredViewPreferenceScope,
  type ApprovalRuleValue,
  type DecidedByKind,
  type EmailDeliveryStatus,
  type EmailRecipientKind,
  type OutboxEventStatus,
  type IdempotencyKeyStatus,
  type ProcessingStatus,
  type ProjectFileKind,
  type ProjectFileMediaStatus,
  type ReviewDecisionValue,
  type ReviewerState,
  type ReviewRequestState,
  type ReviewRequestStatusBefore,
  type ReviewStageValue,
  type ReviewStatus,
  type ReviewSubjectKind,
  type ScriptProductionStatus,
  type StoredLinkScope,
  type PasscodeAlgo,
  type ShareLinkStoredStatus,
  type UploadSessionIntent,
  type UploadSessionStatus,
  type ProjectAccessRequestStatus,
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
  type SetupFeeStatus,
  type ShareLinkMode,
  type TaskPriority,
  type TenantRole,
  type UploadReservationStatus,
  type WorkflowSystemCategory,
  type WorkspacePlanConfig,
  type WorkspaceLockSource,
  type WorkspaceStatus,
  type BillingProviderName,
  type CommentAudience,
  type ChannelKind,
  type ChannelNotify,
  type MessageReferenceKind,
  type GuideCategory,
  type InvoicePaymentMethod,
  type InvoiceStatus,
  type MessageAttachment,
  type NotificationType,
  type ResourceCategory,
  type ScriptApprovalStatus,
  type ScriptVersionReason,
  type ScriptVisibility,
} from "@repo/shared";
import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/**
 * Optimistic locking and per-resource event order (ARCHITECTURE §6.6) for every
 * stateful table. Only `updateVersioned` in the scoped repository bumps them.
 */
const versionColumns = () => ({
  rowVersion: integer("row_version").notNull().default(0),
  eventSeq: integer("event_seq").notNull().default(0),
});

/** A guest's own words carry the name they gave, 1 to 100 characters; nobody else's carry one. */
const guestNameOnlyIf = (byGuest: SQL, name: AnyPgColumn) =>
  sql`CASE WHEN ${byGuest} THEN ${name} IS NOT NULL AND char_length(${name}) BETWEEN 1 AND 100
        ELSE ${name} IS NULL END`;

/**
 * Soft delete of a row in a tree: it hangs nowhere until it is restored or
 * purged, and `deleted_from_id` remembers its parent. No key: that may be gone.
 */
const treeDeletionColumns = () => ({
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedById: text("deleted_by_id").references(() => users.id, { onDelete: "set null" }),
  purgeAfter: timestamp("purge_after", { withTimezone: true }),
  deletedFromId: text("deleted_from_id"),
});

/** A deletion that can be undone until `purge_after`; the worker then removes the row. */
const softDeletionColumns = () => ({
  deletedById: text("deleted_by_id").references(() => users.id, { onDelete: "set null" }),
  purgeAfter: timestamp("purge_after", { withTimezone: true }),
});

/** `column IN (...)` over a shared status list, so the database and the domain agree. */
const oneOf = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value.replace(/'/g, "''")}'`).join(", "));

/**
 * A fractional-indexing order key (`a0`, `a1`, ..., `b00`). Keys compare by byte,
 * so the column uses the "C" collation; Drizzle has no collation option for text.
 */
const orderKey = customType<{ data: string }>({
  dataType: () => 'text COLLATE "C"',
});

/** A Yjs document as it is, not as text. */
const bytes = customType<{ data: Buffer }>({ dataType: () => "bytea" });

const sizeCheck = (width: AnyPgColumn, height: AnyPgColumn, max: number = CANVAS_SIZE_MAX) => {
  const range = sql.raw(`BETWEEN ${CANVAS_SIZE_MIN} AND ${max}`);
  return sql`${width} ${range} AND ${height} ${range}`;
};

/** Exactly the columns of the card's kind are set; `version_id` alone may be left out. */
function canvasItemShape(table: Record<"kind" | "deliverableId" | "versionId" | "projectFileId" | "taskId" | "scriptId" | "scriptBlockId" | "storyboardId" | "storyboardFrameId" | "commentId" | "noteText" | "title", AnyPgColumn>) {
  const all = [table.deliverableId, table.versionId, table.projectFileId, table.taskId, table.scriptId, table.scriptBlockId, table.storyboardId, table.storyboardFrameId, table.commentId, table.noteText, table.title];
  const only = (needed: AnyPgColumn[], optional: AnyPgColumn[] = []) => {
    const rest = all.filter((column) => !needed.includes(column) && !optional.includes(column));
    return sql`num_nonnulls(${sql.join(needed, sql`, `)}) = ${sql.raw(String(needed.length))} AND num_nonnulls(${sql.join(rest, sql`, `)}) = 0`;
  };
  return sql`CASE ${table.kind}
    WHEN 'deliverable' THEN ${only([table.deliverableId], [table.versionId])}
    WHEN 'project_file' THEN ${only([table.projectFileId])}
    WHEN 'storyboard_frame' THEN ${only([table.storyboardId, table.storyboardFrameId])}
    WHEN 'script' THEN ${only([table.scriptId])}
    WHEN 'script_block' THEN ${only([table.scriptId, table.scriptBlockId])}
    WHEN 'task' THEN ${only([table.taskId])}
    WHEN 'comment' THEN ${only([table.commentId])}
    WHEN 'note' THEN ${only([table.noteText])}
    WHEN 'section' THEN ${only([table.title])}
    ELSE false END`;
}

const upTo = (column: AnyPgColumn, length: number) => sql`char_length(${column}) <= ${sql.raw(String(length))}`;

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
    /** Why a `read_only` workspace is locked; a payment lifts only `overdue` (§4.4). */
    lockSource: text("lock_source").$type<WorkspaceLockSource>(),
    planConfig: jsonb("plan_config")
      .$type<WorkspacePlanConfig>()
      .notNull()
      .default(DEFAULT_PLAN_CONFIG),
    setupFeeStatus: text("setup_fee_status")
      .$type<SetupFeeStatus>()
      .notNull()
      .default("pending"),
    payoutsEnabled: boolean("payouts_enabled").notNull().default(false),
    /** IANA name; what "today" and "late" mean for this team. */
    timeZone: text("time_zone").notNull().default("UTC"),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("workspaces_status_idx").on(table.status),
    check("workspaces_status_check", sql`${table.status} IN (${oneOf(WORKSPACE_STATUSES)})`),
    check("workspaces_lock_source_check", sql`${table.lockSource} IN (${oneOf(WORKSPACE_LOCK_SOURCES)})`),
    check("workspaces_time_zone_check", sql`char_length(${table.timeZone}) BETWEEN 1 AND ${sql.raw(String(TIME_ZONE_LENGTH))}`),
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
  (table) => [
    index("clients_workspace_id_idx").on(table.workspaceId),
    unique("clients_ws_id_key").on(table.workspaceId, table.id),
  ],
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
    /** Bumped on role or access change; cached policy context older than this is stale (§5.8). */
    permissionEpoch: integer("permission_epoch").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_members_workspace_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
    index("workspace_members_user_id_idx").on(table.userId),
    index("workspace_members_client_id_idx").on(table.clientId),
    unique("workspace_members_ws_id_key").on(table.workspaceId, table.id),
    // workspace_members_ws_client_fk: ON DELETE SET NULL (client_id), raw SQL in 0008.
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
    foreignKey({
      name: "client_project_access_ws_client_fk",
      columns: [table.workspaceId, table.clientId],
      foreignColumns: [clients.workspaceId, clients.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "client_project_access_ws_member_fk",
      columns: [table.workspaceId, table.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "client_project_access_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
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
    // One pending invitation per address per workspace (A9.1, migration 0019).
    uniqueIndex("invitations_pending_workspace_email_uidx")
      .on(table.workspaceId, sql`lower(${table.email})`)
      .where(sql`${table.status} = 'pending'`),
    // invitations_ws_client_fk: ON DELETE SET NULL (client_id), raw SQL in 0008.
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

/**
 * Tree A: folders between a client and its projects (FOLDERS-V2 §2.2). They
 * hold no content and grant nothing. The parent key pairs `parent_depth` with
 * the parent's `depth`, so a child is exactly one level lower, under the same
 * client: the database refuses a loop. The keys are checked at the end of a
 * statement, so a move must shift the whole subtree in one `UPDATE`.
 */
export const projectContainers = pgTable(
  "project_containers",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Null is the staff-only "No client" root. */
    clientId: text("client_id"),
    rootKey: text("root_key").notNull().generatedAlwaysAs(sql`coalesce(client_id, 'none')`),
    parentId: text("parent_id"),
    depth: smallint("depth").notNull(),
    parentDepth: smallint("parent_depth").notNull().generatedAlwaysAs(sql`depth - 1`),
    name: text("name").notNull(),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...treeDeletionColumns(),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("project_containers_id_uuid_check", table.id),
    check("project_containers_depth_check", sql`${table.depth} BETWEEN 1 AND 5`),
    check("project_containers_top_check", sql`(${table.parentId} IS NULL) = (${table.depth} = 1)`),
    check("project_containers_name_check", sql`char_length(btrim(${table.name})) BETWEEN 1 AND 140`),
    check("project_containers_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
    unique("project_containers_ws_root_id_key").on(table.workspaceId, table.rootKey, table.id),
    unique("project_containers_ws_root_id_depth_key").on(table.workspaceId, table.rootKey, table.id, table.depth),
    foreignKey({
      name: "project_containers_ws_client_fk",
      columns: [table.workspaceId, table.clientId],
      foreignColumns: [clients.workspaceId, clients.id],
    }),
    foreignKey({
      name: "project_containers_parent_fk",
      columns: [table.workspaceId, table.rootKey, table.parentId, table.parentDepth],
      foreignColumns: [table.workspaceId, table.rootKey, table.id, table.depth],
    }),
    uniqueIndex("project_containers_live_name_uidx")
      .on(table.workspaceId, table.rootKey, sql`coalesce(${table.parentId}, '')`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} IS NULL`),
    index("project_containers_purge_idx")
      .on(table.workspaceId, table.purgeAfter)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    index("project_containers_live_parent_idx")
      .on(table.workspaceId, table.rootKey, table.parentId)
      .where(sql`${table.deletedAt} IS NULL`),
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
    /** Where it is filed; null is directly under the client. */
    containerId: text("container_id"),
    rootKey: text("root_key").notNull().generatedAlwaysAs(sql`coalesce(client_id, 'none')`),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").$type<ProjectStatus>().notNull().default("active"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...softDeletionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("projects_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
    index("projects_purge_idx")
      .on(table.workspaceId, table.purgeAfter)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    index("projects_workspace_updated_idx").on(table.workspaceId, table.updatedAt),
    index("projects_workspace_client_idx").on(table.workspaceId, table.clientId),
    index("projects_workspace_status_idx").on(table.workspaceId, table.status),
    index("projects_workspace_container_updated_idx").on(table.workspaceId, table.containerId, table.updatedAt),
    unique("projects_ws_id_key").on(table.workspaceId, table.id),
    // A project sits only in a container of its own client.
    foreignKey({
      name: "projects_container_fk",
      columns: [table.workspaceId, table.rootKey, table.containerId],
      foreignColumns: [projectContainers.workspaceId, projectContainers.rootKey, projectContainers.id],
    }),
    // projects_ws_client_fk: ON DELETE SET NULL (client_id), raw SQL in 0008.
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
    unique("workflow_statuses_ws_id_key").on(table.workspaceId, table.id),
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
    /** Kanban order within a status column: a fractional-indexing key. */
    position: orderKey("position").notNull().default("a0"),
    /** The upload that made this task for its new video; unique, so it makes one. No key: sessions are removed. */
    uploadSessionId: text("upload_session_id"),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("tasks_ws_upload_session_key").on(table.workspaceId, table.uploadSessionId),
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
    unique("tasks_ws_id_key").on(table.workspaceId, table.id),
    unique("tasks_ws_project_id_key").on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: "tasks_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "tasks_ws_status_fk",
      columns: [table.workspaceId, table.statusId],
      foreignColumns: [workflowStatuses.workspaceId, workflowStatuses.id],
    }),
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
    unique("custom_field_definitions_ws_id_key").on(table.workspaceId, table.id),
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
    foreignKey({
      name: "custom_field_values_ws_task_fk",
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_field_values_ws_field_definition_fk",
      columns: [table.workspaceId, table.fieldDefinitionId],
      foreignColumns: [customFieldDefinitions.workspaceId, customFieldDefinitions.id],
    }).onDelete("cascade"),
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
    foreignKey({
      name: "project_folders_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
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
    foreignKey({
      name: "project_member_assignments_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "project_member_assignments_ws_member_fk",
      columns: [table.workspaceId, table.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }).onDelete("cascade"),
  ],
);

/**
 * An editor asking to be assigned to a project (B2c). Not `access_requests`,
 * which is the platform's sign-up queue. `event_seq` orders its outbox events.
 */
export const projectAccessRequests = pgTable(
  "project_access_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    message: text("message"),
    status: text("status").$type<ProjectAccessRequestStatus>().notNull().default("pending"),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    rowVersion: integer("row_version").notNull().default(0),
    eventSeq: integer("event_seq").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("project_access_requests_id_uuid_check", table.id),
    check("project_access_requests_message_length_check", sql`char_length(${table.message}) <= 500`),
    check("project_access_requests_status_check", sql`${table.status} IN ('pending', 'approved', 'declined')`),
    uniqueIndex("project_access_requests_pending_uidx")
      .on(table.workspaceId, table.projectId, table.userId)
      .where(sql`${table.status} = 'pending'`),
    index("project_access_requests_status_idx").on(table.workspaceId, table.status, table.createdAt),
    index("project_access_requests_user_idx").on(table.workspaceId, table.userId, table.status),
    foreignKey({
      name: "project_access_requests_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
  ],
);

export const deliverables = pgTable(
  "deliverables",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    folderName: text("folder_name"),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** D6 payee; set when the first version is committed, editable by PM/owner until final approval. */
    payableEditorId: text("payable_editor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Must be a version of this deliverable: deferred FK `deliverables_current_version_fk` (raw SQL). */
    currentVersionId: text("current_version_id"),
    /** Mirrors the current version's review status. */
    status: text("status").$type<ReviewStatus>().notNull().default("draft"),
    isArchived: boolean("is_archived").notNull().default(false),
    /** Delivered when set; reopening clears it (audited). */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...softDeletionColumns(),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("deliverables_ws_id_key").on(table.workspaceId, table.id),
    unique("deliverables_ws_proj_id").on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: "deliverables_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    // deliverables_ws_task_fk: ON DELETE SET NULL (task_id), raw SQL in 0008.
    // deliverables_name_fts_idx: GIN full-text index on name, raw SQL (0007, renamed in 0011).
    check("deliverables_status_check", sql`${table.status} IN (${oneOf(REVIEW_STATUSES)})`),
    check("deliverables_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
    index("deliverables_purge_idx")
      .on(table.workspaceId, table.purgeAfter)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    index("deliverables_delivered_idx")
      .on(table.workspaceId, table.deliveredAt)
      .where(sql`${table.deliveredAt} IS NOT NULL`),
    index("deliverables_workspace_project_updated_idx").on(
      table.workspaceId,
      table.projectId,
      table.updatedAt,
    ),
    index("deliverables_workspace_folder_idx").on(table.workspaceId, table.folderName),
  ],
);

export const versions = pgTable(
  "versions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    deliverableId: text("deliverable_id")
      .notNull()
      .references(() => deliverables.id, { onDelete: "cascade" }),
    /** Display only (Invariant 2); code and URLs use `id`. */
    versionNumber: integer("version_number").notNull(),
    originalKey: text("original_key").notNull(),
    hlsMasterKey: text("hls_master_key"),
    posterKey: text("poster_key"),
    vttSpriteKey: text("vtt_sprite_key"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    fpsNum: integer("fps_num"),
    fpsDen: integer("fps_den"),
    durationFrames: integer("duration_frames"),
    ptsOffsetMs: integer("pts_offset_ms").notNull().default(0),
    width: integer("width"),
    height: integer("height"),
    contentSha256Partial: text("content_sha256_partial"),
    /** Sanitised name the uploader sent; keys never contain it. Null on legacy rows. */
    originalFileName: text("original_file_name"),
    processingStatus: text("processing_status")
      .$type<ProcessingStatus>()
      .notNull()
      .default("uploading"),
    reviewStatus: text("review_status").$type<ReviewStatus>().notNull().default("draft"),
    transcodeError: text("transcode_error"),
    /** A8: an encode in flight holds this; another job for the version skips until it passes. */
    transcodeClaimedUntil: timestamp("transcode_claimed_until", { withTimezone: true }),
    transcodeAttempts: integer("transcode_attempts").notNull().default(0),
    isClientVisible: boolean("is_client_visible").notNull().default(false),
    clientDownloadEnabled: boolean("client_download_enabled").notNull().default(false),
    /** The last time a client or guest opened it: after that, a client note may not go back to internal. */
    externalOpenedAt: timestamp("external_opened_at", { withTimezone: true }),
    /** Who uploaded it; a version keeps its uploader, so users with versions are not hard-deleted. */
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...softDeletionColumns(),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("versions_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
    index("versions_purge_idx")
      .on(table.workspaceId, table.purgeAfter)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    unique("versions_ws_id_key").on(table.workspaceId, table.id),
    unique("versions_ws_deliv_id").on(table.workspaceId, table.deliverableId, table.id),
    foreignKey({
      name: "versions_ws_deliverable_fk",
      columns: [table.workspaceId, table.deliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.id],
    }).onDelete("cascade"),
    check(
      "versions_processing_status_check",
      sql`${table.processingStatus} IN (${oneOf(PROCESSING_STATUSES)})`,
    ),
    check("versions_review_status_check", sql`${table.reviewStatus} IN (${oneOf(REVIEW_STATUSES)})`),
    uniqueIndex("versions_deliverable_version_uidx").on(
      table.workspaceId,
      table.deliverableId,
      table.versionNumber,
    ),
    index("versions_workspace_processing_idx").on(table.workspaceId, table.processingStatus),
  ],
);

export const uploadReservations = pgTable(
  "upload_reservations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Unknown until the upload completes for a new deliverable (§7.1, upload_sessions). */
    deliverableId: text("deliverable_id").references(() => deliverables.id, {
      onDelete: "cascade",
    }),
    /** Set on completion. */
    versionId: text("version_id").references(() => versions.id, { onDelete: "cascade" }),
    /** Unused since A7a: the S3 upload id lives on `upload_sessions.s3_upload_id`. */
    uploadId: text("upload_id"),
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
    unique("upload_reservations_ws_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "upload_reservations_ws_deliverable_fk",
      columns: [table.workspaceId, table.deliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "upload_reservations_ws_version_fk",
      columns: [table.workspaceId, table.versionId],
      foreignColumns: [versions.workspaceId, versions.id],
    }).onDelete("cascade"),
    index("upload_reservations_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.expiresAt,
    ),
  ],
);

/** STORYBOARDS-PLAN §2.2. The board is the live draft; a version is what was published of it. */
export const storyboards = pgTable(
  "storyboards",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    deliverableId: text("deliverable_id"),
    title: text("title").notNull(),
    /** Mirrors the newest published version's review status. */
    status: text("status").$type<ReviewStatus>().notNull().default("draft"),
    /** Deferred FK `storyboards_current_version_fk` (raw SQL): a version of this board. */
    currentVersionId: text("current_version_id"),
    aspectRatio: text("aspect_ratio").$type<StoryboardAspectRatio>().notNull().default("16:9"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("storyboards_id_uuid_check", table.id),
    unique("storyboards_ws_id_key").on(table.workspaceId, table.id),
    // For `rr_storyboard_project_consistent`: a board with a review request never changes project.
    unique("storyboards_ws_project_id_key").on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: "storyboards_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    // storyboards_ws_deliverable_fk: the board's own project, ON DELETE SET NULL (deliverable_id), raw SQL.
    check("storyboards_title_check", sql`char_length(btrim(${table.title})) BETWEEN 1 AND ${sql.raw(String(STORYBOARD_TITLE_LENGTH))}`),
    check("storyboards_status_check", sql`${table.status} IN (${oneOf(REVIEW_STATUSES)})`),
    check("storyboards_aspect_ratio_check", sql`${table.aspectRatio} IN (${oneOf(STORYBOARD_ASPECT_RATIOS)})`),
    index("storyboards_ws_project_updated_idx").on(table.workspaceId, table.projectId, table.updatedAt, table.id),
  ],
);

/** A pasted or dropped picture. Immutable once `ready`; the original keeps its metadata and is the team's. */
export const storyboardImages = pgTable(
  "storyboard_images",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyboardId: text("storyboard_id").notNull(),
    originalObjectKey: text("original_object_key").notNull(),
    displayObjectKey: text("display_object_key"),
    thumbObjectKey: text("thumb_object_key"),
    status: text("status").$type<StoryboardImageStatus>().notNull().default("uploading"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    width: integer("width"),
    height: integer("height"),
    uploadedById: text("uploaded_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("storyboard_images_id_uuid_check", table.id),
    unique("storyboard_images_ws_board_id_key").on(table.workspaceId, table.storyboardId, table.id),
    foreignKey({
      name: "storyboard_images_ws_board_fk",
      columns: [table.workspaceId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.id],
    }).onDelete("cascade"),
    check("storyboard_images_status_check", sql`${table.status} IN (${oneOf(STORYBOARD_IMAGE_STATUSES)})`),
    check("storyboard_images_size_check", sql`${table.sizeBytes} BETWEEN 1 AND ${sql.raw(String(STORYBOARD_IMAGE_MAX_BYTES))}`),
  ],
);

export const storyboardFrames = pgTable(
  "storyboard_frames",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyboardId: text("storyboard_id").notNull(),
    position: orderKey("position").notNull(),
    shotNumber: text("shot_number").notNull().default(""),
    caption: text("caption").notNull().default(""),
    /** The team's alone: never copied into a version. */
    notes: text("notes").notNull().default(""),
    durationMs: integer("duration_ms"),
    imageId: text("image_id"),
    scriptId: text("script_id"),
    scriptBlockId: text("script_block_id"),
    taskId: text("task_id"),
    deliverableId: text("deliverable_id"),
    /** A tombstone once the frame was published or commented on; otherwise the row is deleted. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("storyboard_frames_id_uuid_check", table.id),
    unique("storyboard_frames_ws_board_id_key").on(table.workspaceId, table.storyboardId, table.id),
    foreignKey({
      name: "storyboard_frames_ws_board_fk",
      columns: [table.workspaceId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "storyboard_frames_ws_image_fk",
      columns: [table.workspaceId, table.storyboardId, table.imageId],
      foreignColumns: [storyboardImages.workspaceId, storyboardImages.storyboardId, storyboardImages.id],
    }),
    // _ws_script_fk, _ws_task_fk, _ws_deliverable_fk: ON DELETE SET NULL (column), raw SQL.
    check("storyboard_frames_shot_number_check", upTo(table.shotNumber, STORYBOARD_SHOT_NUMBER_LENGTH)),
    check("storyboard_frames_caption_check", upTo(table.caption, STORYBOARD_CAPTION_LENGTH)),
    check("storyboard_frames_notes_check", upTo(table.notes, STORYBOARD_NOTES_LENGTH)),
    check("storyboard_frames_duration_check", sql`${table.durationMs} BETWEEN 0 AND ${sql.raw(String(STORYBOARD_MAX_DURATION_MS))}`),
    check(
      "storyboard_frames_script_link_check",
      sql`(${table.scriptId} IS NULL) = (${table.scriptBlockId} IS NULL)
        AND (${table.scriptBlockId} IS NULL OR char_length(${table.scriptBlockId}) BETWEEN 1 AND ${sql.raw(String(SCRIPT_BLOCK_ID_LENGTH))})`,
    ),
    index("storyboard_frames_board_position_idx").on(table.workspaceId, table.storyboardId, table.position, table.id),
    index("storyboard_frames_task_idx").on(table.workspaceId, table.taskId).where(sql`${table.taskId} IS NOT NULL`),
  ],
);

/** Published content, fixed: the runtime role gets no UPDATE on it or on its frames' rows. */
export const storyboardVersions = pgTable(
  "storyboard_versions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyboardId: text("storyboard_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    /** The board's name and shape when this was made: later ones are not for those outside. */
    title: text("title").notNull(),
    aspectRatio: text("aspect_ratio").$type<StoryboardAspectRatio>().notNull(),
    label: text("label").notNull(),
    reviewStatus: text("review_status").$type<ReviewStatus>().notNull().default("draft"),
    isClientVisible: boolean("is_client_visible").notNull().default(false),
    clientDownloadEnabled: boolean("client_download_enabled").notNull().default(false),
    publishedById: text("published_by_id")
      .notNull()
      .references(() => users.id),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("storyboard_versions_id_uuid_check", table.id),
    unique("storyboard_versions_board_number_key").on(table.storyboardId, table.versionNumber),
    unique("storyboard_versions_ws_id_key").on(table.workspaceId, table.id),
    unique("storyboard_versions_ws_board_id_key").on(table.workspaceId, table.storyboardId, table.id),
    foreignKey({
      name: "storyboard_versions_ws_board_fk",
      columns: [table.workspaceId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.id],
    }).onDelete("cascade"),
    check("storyboard_versions_label_check", sql`char_length(btrim(${table.label})) >= 1 AND char_length(${table.label}) <= ${sql.raw(String(STORYBOARD_VERSION_LABEL_LENGTH))}`),
    check("storyboard_versions_title_check", sql`char_length(btrim(${table.title})) BETWEEN 1 AND ${sql.raw(String(STORYBOARD_TITLE_LENGTH))}`),
    check("storyboard_versions_aspect_ratio_check", sql`${table.aspectRatio} IN (${oneOf(STORYBOARD_ASPECT_RATIOS)})`),
    check("storyboard_versions_review_status_check", sql`${table.reviewStatus} IN (${oneOf(REVIEW_STATUSES)})`),
  ],
);

export const storyboardVersionFrames = pgTable(
  "storyboard_version_frames",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyboardId: text("storyboard_id").notNull(),
    storyboardVersionId: text("storyboard_version_id").notNull(),
    frameId: text("frame_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    shotNumber: text("shot_number").notNull(),
    caption: text("caption").notNull(),
    durationMs: integer("duration_ms"),
    imageId: text("image_id"),
    /** The links as they were: history, so no keys. Who may see a target is judged when it is read. */
    scriptId: text("script_id"),
    scriptBlockId: text("script_block_id"),
    taskId: text("task_id"),
    deliverableId: text("deliverable_id"),
  },
  (table) => [
    primaryKey({ columns: [table.storyboardVersionId, table.frameId] }),
    unique("storyboard_version_frames_ordinal_key").on(table.storyboardVersionId, table.ordinal),
    foreignKey({
      name: "storyboard_version_frames_ws_version_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardVersionId],
      foreignColumns: [storyboardVersions.workspaceId, storyboardVersions.storyboardId, storyboardVersions.id],
    }).onDelete("cascade"),
    // No action: a published frame cannot be removed, only tombstoned.
    foreignKey({
      name: "storyboard_version_frames_ws_frame_fk",
      columns: [table.workspaceId, table.storyboardId, table.frameId],
      foreignColumns: [storyboardFrames.workspaceId, storyboardFrames.storyboardId, storyboardFrames.id],
    }),
    foreignKey({
      name: "storyboard_version_frames_ws_image_fk",
      columns: [table.workspaceId, table.storyboardId, table.imageId],
      foreignColumns: [storyboardImages.workspaceId, storyboardImages.storyboardId, storyboardImages.id],
    }),
  ],
);

/** A PDF of a published version, made by the worker and removed after a day. */
export const storyboardExports = pgTable(
  "storyboard_exports",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storyboardId: text("storyboard_id").notNull(),
    storyboardVersionId: text("storyboard_version_id").notNull(),
    audience: text("audience").$type<StoryboardExportAudience>().notNull(),
    layout: smallint("layout").notNull(),
    status: text("status").$type<StoryboardExportStatus>().notNull().default("pending"),
    objectKey: text("object_key"),
    requestedById: text("requested_by_id").references(() => users.id, { onDelete: "set null" }),
    /** A guest's export is read through the same link, in the same session, and by nobody else. */
    shareLinkId: text("share_link_id"),
    guestSessionId: text("guest_session_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("storyboard_exports_id_uuid_check", table.id),
    foreignKey({
      name: "storyboard_exports_ws_version_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardVersionId],
      foreignColumns: [storyboardVersions.workspaceId, storyboardVersions.storyboardId, storyboardVersions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "storyboard_exports_ws_guest_session_fk",
      columns: [table.workspaceId, table.shareLinkId, table.guestSessionId],
      foreignColumns: [guestSessions.workspaceId, guestSessions.shareLinkId, guestSessions.id],
    }).onDelete("cascade"),
    check(
      "storyboard_exports_guest_check",
      sql`num_nonnulls(${table.shareLinkId}, ${table.guestSessionId}) IN (0, 2) AND (${table.guestSessionId} IS NULL OR (${table.requestedById} IS NULL AND ${table.audience} = 'client'))`,
    ),
    check("storyboard_exports_audience_check", sql`${table.audience} IN (${oneOf(STORYBOARD_EXPORT_AUDIENCES)})`),
    check("storyboard_exports_layout_check", sql`${table.layout} IN (${sql.raw(STORYBOARD_EXPORT_LAYOUTS.join(", "))})`),
    check("storyboard_exports_status_check", sql`${table.status} IN (${oneOf(STORYBOARD_EXPORT_STATUSES)})`),
    index("storyboard_exports_expiry_idx").on(table.workspaceId, table.expiresAt),
  ],
);

/** One live board a project (CANVAS-MODE-PLAN §4). Items hold ids and nothing of what they point at. */
export const canvases = pgTable(
  "canvases",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    /** What clients and guests are shown: `canvases_current_publication_fk` (raw SQL, deferred). */
    currentPublicationId: text("current_publication_id"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("canvases_id_uuid_check", table.id),
    unique("canvases_ws_project_key").on(table.workspaceId, table.projectId),
    unique("canvases_ws_id_key").on(table.workspaceId, table.id),
    unique("canvases_ws_project_id_key").on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: "canvases_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
  ],
);

/** Every target key carries `project_id`, so a board can only hold things of its own project. */
export const canvasItems = pgTable(
  "canvas_items",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    canvasId: text("canvas_id").notNull(),
    kind: text("kind").$type<CanvasItemKind>().notNull(),
    x: doublePrecision("x").notNull(),
    y: doublePrecision("y").notNull(),
    width: doublePrecision("width").notNull(),
    height: doublePrecision("height").notNull(),
    stackKey: orderKey("stack_key").notNull(),
    deliverableId: text("deliverable_id"),
    /** Null means "the newest the reader may see". */
    versionId: text("version_id"),
    projectFileId: text("project_file_id"),
    taskId: text("task_id"),
    scriptId: text("script_id"),
    scriptBlockId: text("script_block_id"),
    storyboardId: text("storyboard_id"),
    storyboardFrameId: text("storyboard_frame_id"),
    commentId: text("comment_id"),
    noteText: text("note_text"),
    /** A section's name; no other card has one. */
    title: text("title"),
    tone: text("tone").$type<CanvasTone>().notNull().default("neutral"),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("canvas_items_id_uuid_check", table.id),
    unique("canvas_items_ws_canvas_id_key").on(table.workspaceId, table.canvasId, table.id),
    foreignKey({
      name: "canvas_items_ws_canvas_fk",
      columns: [table.workspaceId, table.projectId, table.canvasId],
      foreignColumns: [canvases.workspaceId, canvases.projectId, canvases.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_deliverable_fk",
      columns: [table.workspaceId, table.projectId, table.deliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.projectId, deliverables.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_version_fk",
      columns: [table.workspaceId, table.deliverableId, table.versionId],
      foreignColumns: [versions.workspaceId, versions.deliverableId, versions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_file_fk",
      columns: [table.workspaceId, table.projectId, table.projectFileId],
      foreignColumns: [projectFiles.workspaceId, projectFiles.projectId, projectFiles.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_task_fk",
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
    }).onDelete("cascade"),
    // A script that moves takes its cards off the board it leaves (the command does that first).
    foreignKey({
      name: "canvas_items_ws_script_fk",
      columns: [table.workspaceId, table.projectId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.projectId, scripts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_storyboard_fk",
      columns: [table.workspaceId, table.projectId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.projectId, storyboards.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_frame_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardFrameId],
      foreignColumns: [storyboardFrames.workspaceId, storyboardFrames.storyboardId, storyboardFrames.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_items_ws_comment_fk",
      columns: [table.workspaceId, table.commentId],
      foreignColumns: [comments.workspaceId, comments.id],
    }).onDelete("cascade"),
    check("canvas_items_kind_check", canvasItemShape(table)),
    check("canvas_items_place_check", sql`abs(${table.x}) <= ${sql.raw(String(CANVAS_COORDINATE_MAX))} AND abs(${table.y}) <= ${sql.raw(String(CANVAS_COORDINATE_MAX))}`),
    check(
      "canvas_items_size_check",
      sql`CASE ${table.kind} WHEN 'section' THEN ${sizeCheck(table.width, table.height, CANVAS_SECTION_SIZE_MAX)} ELSE ${sizeCheck(table.width, table.height)} END`,
    ),
    check("canvas_items_title_check", sql`char_length(${table.title}) BETWEEN 1 AND ${sql.raw(String(CANVAS_SECTION_TITLE_LENGTH))}`),
    check("canvas_items_note_check", upTo(table.noteText, CANVAS_NOTE_LENGTH)),
    check("canvas_items_block_check", sql`char_length(${table.scriptBlockId}) BETWEEN 1 AND ${sql.raw(String(SCRIPT_BLOCK_ID_LENGTH))}`),
    check("canvas_items_tone_check", sql`${table.tone} IN (${oneOf(CANVAS_TONES)})`),
    index("canvas_items_ws_canvas_idx").on(table.workspaceId, table.canvasId),
  ],
);

export const canvasEdges = pgTable(
  "canvas_edges",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    canvasId: text("canvas_id").notNull(),
    fromItemId: text("from_item_id").notNull(),
    toItemId: text("to_item_id").notNull(),
    label: text("label"),
    style: text("style").$type<CanvasEdgeStyle>().notNull().default("arrow"),
    tone: text("tone").$type<CanvasTone>().notNull().default("neutral"),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("canvas_edges_id_uuid_check", table.id),
    foreignKey({
      name: "canvas_edges_ws_canvas_fk",
      columns: [table.workspaceId, table.canvasId],
      foreignColumns: [canvases.workspaceId, canvases.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_edges_ws_from_fk",
      columns: [table.workspaceId, table.canvasId, table.fromItemId],
      foreignColumns: [canvasItems.workspaceId, canvasItems.canvasId, canvasItems.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_edges_ws_to_fk",
      columns: [table.workspaceId, table.canvasId, table.toItemId],
      foreignColumns: [canvasItems.workspaceId, canvasItems.canvasId, canvasItems.id],
    }).onDelete("cascade"),
    check("canvas_edges_ends_check", sql`${table.fromItemId} <> ${table.toItemId}`),
    check("canvas_edges_label_check", upTo(table.label, CANVAS_EDGE_LABEL_LENGTH)),
    check("canvas_edges_style_check", sql`${table.style} IN (${oneOf(CANVAS_EDGE_STYLES)})`),
    check("canvas_edges_tone_check", sql`${table.tone} IN (${oneOf(CANVAS_TONES)})`),
    index("canvas_edges_ws_canvas_idx").on(table.workspaceId, table.canvasId),
  ],
);

/** What a client may be shown, as it was published. Holds no note, label, task, raw file or person. */
export const canvasPublications = pgTable(
  "canvas_publications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    canvasId: text("canvas_id").notNull(),
    number: integer("number").notNull(),
    publishedById: text("published_by_id")
      .notNull()
      .references(() => users.id),
    /** The company it was published for. Outside the team it is read by that company alone. */
    clientId: text("client_id"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("canvas_publications_id_uuid_check", table.id),
    unique("canvas_publications_number_key").on(table.canvasId, table.number),
    unique("canvas_publications_ws_id_key").on(table.workspaceId, table.id),
    unique("canvas_publications_ws_canvas_id_key").on(table.workspaceId, table.canvasId, table.id),
    foreignKey({
      name: "canvas_publications_ws_client_fk",
      columns: [table.workspaceId, table.clientId],
      foreignColumns: [clients.workspaceId, clients.id],
    }),
    foreignKey({
      name: "canvas_publications_ws_canvas_fk",
      columns: [table.workspaceId, table.projectId, table.canvasId],
      foreignColumns: [canvases.workspaceId, canvases.projectId, canvases.id],
    }).onDelete("cascade"),
  ],
);

export const canvasPublicationItems = pgTable(
  "canvas_publication_items",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    kind: text("kind").$type<CanvasPublishedKind>().notNull(),
    x: doublePrecision("x").notNull(),
    y: doublePrecision("y").notNull(),
    width: doublePrecision("width").notNull(),
    height: doublePrecision("height").notNull(),
    deliverableId: text("deliverable_id"),
    versionId: text("version_id"),
    storyboardId: text("storyboard_id"),
    storyboardVersionId: text("storyboard_version_id"),
    storyboardFrameId: text("storyboard_frame_id"),
    scriptId: text("script_id"),
    scriptVersionId: text("script_version_id"),
    scriptBlockId: text("script_block_id"),
  },
  (table) => [
    primaryKey({ name: "canvas_publication_items_pkey", columns: [table.publicationId, table.ordinal] }),
    foreignKey({
      name: "canvas_publication_items_ws_publication_fk",
      columns: [table.workspaceId, table.publicationId],
      foreignColumns: [canvasPublications.workspaceId, canvasPublications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_publication_items_ws_version_fk",
      columns: [table.workspaceId, table.deliverableId, table.versionId],
      foreignColumns: [versions.workspaceId, versions.deliverableId, versions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_publication_items_ws_board_version_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardVersionId],
      foreignColumns: [storyboardVersions.workspaceId, storyboardVersions.storyboardId, storyboardVersions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_publication_items_ws_frame_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardFrameId],
      foreignColumns: [storyboardFrames.workspaceId, storyboardFrames.storyboardId, storyboardFrames.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_publication_items_ws_script_version_fk",
      columns: [table.workspaceId, table.scriptId, table.scriptVersionId],
      foreignColumns: [scriptVersions.workspaceId, scriptVersions.scriptId, scriptVersions.id],
    }).onDelete("cascade"),
    check(
      "canvas_publication_items_kind_check",
      sql`CASE ${table.kind}
        WHEN 'deliverable' THEN num_nonnulls(${table.deliverableId}, ${table.versionId}) = 2 AND num_nonnulls(${table.storyboardId}, ${table.storyboardVersionId}, ${table.storyboardFrameId}, ${table.scriptId}, ${table.scriptVersionId}, ${table.scriptBlockId}) = 0
        WHEN 'storyboard_frame' THEN num_nonnulls(${table.storyboardId}, ${table.storyboardVersionId}, ${table.storyboardFrameId}) = 3 AND num_nonnulls(${table.deliverableId}, ${table.versionId}, ${table.scriptId}, ${table.scriptVersionId}, ${table.scriptBlockId}) = 0
        WHEN 'script_block' THEN num_nonnulls(${table.scriptId}, ${table.scriptVersionId}, ${table.scriptBlockId}) = 3 AND num_nonnulls(${table.deliverableId}, ${table.versionId}, ${table.storyboardId}, ${table.storyboardVersionId}, ${table.storyboardFrameId}) = 0
        ELSE false END`,
    ),
    check("canvas_publication_items_size_check", sizeCheck(table.width, table.height)),
  ],
);

export const canvasPublicationEdges = pgTable(
  "canvas_publication_edges",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").notNull(),
    fromOrdinal: integer("from_ordinal").notNull(),
    toOrdinal: integer("to_ordinal").notNull(),
    style: text("style").$type<CanvasEdgeStyle>().notNull(),
  },
  (table) => [
    primaryKey({ name: "canvas_publication_edges_pkey", columns: [table.publicationId, table.fromOrdinal, table.toOrdinal] }),
    foreignKey({
      name: "canvas_publication_edges_ws_publication_fk",
      columns: [table.workspaceId, table.publicationId],
      foreignColumns: [canvasPublications.workspaceId, canvasPublications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_publication_edges_from_fk",
      columns: [table.publicationId, table.fromOrdinal],
      foreignColumns: [canvasPublicationItems.publicationId, canvasPublicationItems.ordinal],
    }).onDelete("cascade"),
    foreignKey({
      name: "canvas_publication_edges_to_fk",
      columns: [table.publicationId, table.toOrdinal],
      foreignColumns: [canvasPublicationItems.publicationId, canvasPublicationItems.ordinal],
    }).onDelete("cascade"),
    check("canvas_publication_edges_style_check", sql`${table.style} IN (${oneOf(CANVAS_EDGE_STYLES)})`),
  ],
);

/** Drawings on the live board: the team's own. `geometry` holds the fields of its kind. */
export const canvasShapes = pgTable(
  "canvas_shapes",
  {
    id: text("id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    canvasId: text("canvas_id").notNull(),
    kind: text("kind").$type<DrawingKind>().notNull(),
    color: text("color").$type<DrawingColor>().notNull(),
    strokeWidth: text("stroke_width").$type<DrawingWidth>().notNull(),
    geometry: jsonb("geometry").$type<DrawingGeometry>().notNull(),
    z: integer("z").notNull(),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Kept for undo; the purge removes it for good. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedById: text("deleted_by_id").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    primaryKey({ name: "canvas_shapes_pkey", columns: [table.workspaceId, table.canvasId, table.id] }),
    uuidCheck("canvas_shapes_id_uuid_check", table.id),
    foreignKey({
      name: "canvas_shapes_ws_canvas_fk",
      columns: [table.workspaceId, table.canvasId],
      foreignColumns: [canvases.workspaceId, canvases.id],
    }).onDelete("cascade"),
    check("canvas_shapes_kind_check", sql`${table.kind} IN (${oneOf(DRAWING_KINDS)})`),
    check("canvas_shapes_color_check", sql`${table.color} IN (${oneOf(DRAWING_COLORS)})`),
    check("canvas_shapes_width_check", sql`${table.strokeWidth} IN (${oneOf(DRAWING_WIDTHS)})`),
    check("canvas_shapes_geometry_check", sql`jsonb_typeof(${table.geometry}) = 'object' AND octet_length(${table.geometry}::text) <= ${sql.raw(String(CANVAS_SHAPE_GEOMETRY_BYTES))}`),
    check(
      "canvas_shapes_points_check",
      sql`CASE WHEN ${table.kind} <> 'stroke' THEN true WHEN jsonb_typeof(${table.geometry} -> 'points') = 'array' THEN jsonb_array_length(${table.geometry} -> 'points') BETWEEN 2 AND ${sql.raw(String(DRAWING_POINTS_MAX))} ELSE false END`,
    ),
    check("canvas_shapes_text_check", sql`${table.kind} <> 'text' OR coalesce(char_length(${table.geometry} ->> 'text') BETWEEN 1 AND ${sql.raw(String(DRAWING_TEXT_MAX))}, false)`),
    index("canvas_shapes_ws_canvas_idx").on(table.workspaceId, table.canvasId, table.createdAt, table.id),
    index("canvas_shapes_ws_deleted_idx").on(table.workspaceId, table.deletedAt).where(sql`${table.deletedAt} IS NOT NULL`),
  ],
);

/** The annotation layer as it was published. Append-only, like the cards beside it. */
export const canvasPublicationShapes = pgTable(
  "canvas_publication_shapes",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    kind: text("kind").$type<CanvasPublicationShapeKind>().notNull(),
    /** A drawing's colour, or the tone of a section or an arrow. */
    color: text("color").$type<DrawingColor | CanvasTone>().notNull(),
    strokeWidth: text("stroke_width").$type<DrawingWidth>(),
    geometry: jsonb("geometry").$type<Record<string, unknown>>().notNull(),
    text: text("text"),
    /**
     * The ordinals of the cards it lies over. It is shown only while every one of them is:
     * also when a card's own row has gone with what it showed.
     */
    touches: integer("touches").array().notNull(),
  },
  (table) => [
    primaryKey({ name: "canvas_publication_shapes_pkey", columns: [table.publicationId, table.ordinal] }),
    foreignKey({
      name: "canvas_publication_shapes_ws_publication_fk",
      columns: [table.workspaceId, table.publicationId],
      foreignColumns: [canvasPublications.workspaceId, canvasPublications.id],
    }).onDelete("cascade"),
    check("canvas_publication_shapes_kind_check", sql`${table.kind} IN (${oneOf(CANVAS_PUBLICATION_SHAPE_KINDS)})`),
    check(
      "canvas_publication_shapes_style_check",
      sql`CASE WHEN ${table.kind} IN (${oneOf(DRAWING_KINDS)})
        THEN ${table.color} IN (${oneOf(DRAWING_COLORS)}) AND coalesce(${table.strokeWidth} IN (${oneOf(DRAWING_WIDTHS)}), false)
        ELSE ${table.color} IN (${oneOf(CANVAS_TONES)}) AND ${table.strokeWidth} IS NULL END`,
    ),
    check(
      "canvas_publication_shapes_text_check",
      sql`CASE ${table.kind}
        WHEN 'text' THEN coalesce(char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(DRAWING_TEXT_MAX))}, false)
        WHEN 'section' THEN coalesce(char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(CANVAS_SECTION_TITLE_LENGTH))}, false)
        WHEN 'edge_label' THEN ${table.text} IS NULL OR char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(CANVAS_EDGE_LABEL_LENGTH))}
        ELSE ${table.text} IS NULL END`,
    ),
    check("canvas_publication_shapes_geometry_check", sql`octet_length(${table.geometry}::text) <= ${sql.raw(String(CANVAS_SHAPE_GEOMETRY_BYTES))}`),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** The subject: a version, a task, a script or a storyboard, exactly one (`comments_subject_check`). */
    versionId: text("version_id").references(() => versions.id, { onDelete: "cascade" }),
    taskId: text("task_id"),
    scriptId: text("script_id"),
    /** The published version it is about; null for a team comment on the live draft. */
    scriptVersionId: text("script_version_id"),
    /** The block of the document it stands beside; null for the script as a whole. */
    scriptBlockId: text("script_block_id"),
    storyboardId: text("storyboard_id"),
    /** The published version it is about; null for a team comment on the live board. */
    storyboardVersionId: text("storyboard_version_id"),
    /** The frame it stands beside; null for the board as a whole. Not `frame`, which is a video's. */
    storyboardFrameId: text("storyboard_frame_id"),
    canvasId: text("canvas_id"),
    /** The publication it is about; null for a team comment on the live canvas. */
    canvasPublicationId: text("canvas_publication_id"),
    /** The card of the live canvas it is pinned to; cleared when the card goes (`comments_ws_canvas_item_fk`, raw SQL). */
    canvasItemId: text("canvas_item_id"),
    /** The card of the publication it stands beside. */
    canvasOrdinal: integer("canvas_ordinal"),
    pinX: doublePrecision("pin_x"),
    pinY: doublePrecision("pin_y"),
    pinSpace: text("pin_space").$type<CanvasPinSpace>(),
    parentId: text("parent_id"),
    /** The client's note that this team thread is about (CONVERSATIONS §5A, "Discuss with team"). */
    aboutCommentId: text("about_comment_id"),
    /** Exactly one of `author_user_id` / `guest_identity_id` is set (`comments_one_author`). */
    /** History keeps its author, so users with comments are not hard-deleted. */
    authorUserId: text("author_user_id").references(() => users.id),
    guestIdentityId: text("guest_identity_id"),
    /** The name of the session that wrote it. The identity's belongs to whoever used the address first. */
    guestName: text("guest_name"),
    /** Frame on the version's timeline; null for a general comment. */
    frame: integer("frame"),
    frameEnd: integer("frame_end"),
    /** Rich-text document (TipTap JSON); `plain_text` is its text for search and email. */
    body: jsonb("body").$type<Record<string, unknown>>().notNull(),
    plainText: text("plain_text").notNull(),
    /** D9: set by the command (staff top level internal, client/guest client, replies inherit). */
    audience: text("audience").$type<CommentAudience>().notNull(),
    /**
     * The company the project was of when a note on a published version was written; only it,
     * outside the team, reads the note. Its project may move. Null on the team's own subjects.
     */
    clientId: text("client_id"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("comments_ws_id_key").on(table.workspaceId, table.id),
    unique("comments_ws_version_id_id_key").on(table.workspaceId, table.versionId, table.id),
    foreignKey({
      name: "comments_ws_version_fk",
      columns: [table.workspaceId, table.versionId],
      foreignColumns: [versions.workspaceId, versions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_parent_fk",
      columns: [table.workspaceId, table.versionId, table.parentId],
      foreignColumns: [table.workspaceId, table.versionId, table.id],
    }),
    // One parent key per subject: each skips the rows of the other, so a reply never crosses subjects.
    unique("comments_ws_task_id_id_key").on(table.workspaceId, table.taskId, table.id),
    foreignKey({
      name: "comments_ws_task_fk",
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_task_parent_fk",
      columns: [table.workspaceId, table.taskId, table.parentId],
      foreignColumns: [table.workspaceId, table.taskId, table.id],
    }),
    unique("comments_ws_script_id_id_key").on(table.workspaceId, table.scriptId, table.id),
    foreignKey({
      name: "comments_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_script_version_fk",
      columns: [table.workspaceId, table.scriptId, table.scriptVersionId],
      foreignColumns: [scriptVersions.workspaceId, scriptVersions.scriptId, scriptVersions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_script_parent_fk",
      columns: [table.workspaceId, table.scriptId, table.parentId],
      foreignColumns: [table.workspaceId, table.scriptId, table.id],
    }),
    unique("comments_ws_storyboard_id_id_key").on(table.workspaceId, table.storyboardId, table.id),
    foreignKey({
      name: "comments_ws_storyboard_fk",
      columns: [table.workspaceId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_storyboard_version_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardVersionId],
      foreignColumns: [storyboardVersions.workspaceId, storyboardVersions.storyboardId, storyboardVersions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_storyboard_frame_fk",
      columns: [table.workspaceId, table.storyboardId, table.storyboardFrameId],
      foreignColumns: [storyboardFrames.workspaceId, storyboardFrames.storyboardId, storyboardFrames.id],
    }),
    foreignKey({
      name: "comments_ws_storyboard_parent_fk",
      columns: [table.workspaceId, table.storyboardId, table.parentId],
      foreignColumns: [table.workspaceId, table.storyboardId, table.id],
    }),
    unique("comments_ws_canvas_id_id_key").on(table.workspaceId, table.canvasId, table.id),
    foreignKey({
      name: "comments_ws_canvas_fk",
      columns: [table.workspaceId, table.canvasId],
      foreignColumns: [canvases.workspaceId, canvases.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_canvas_publication_fk",
      columns: [table.workspaceId, table.canvasId, table.canvasPublicationId],
      foreignColumns: [canvasPublications.workspaceId, canvasPublications.canvasId, canvasPublications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "comments_ws_canvas_parent_fk",
      columns: [table.workspaceId, table.canvasId, table.parentId],
      foreignColumns: [table.workspaceId, table.canvasId, table.id],
    }),
    // A guest's comments outlive neither silently: deleting an identity with comments fails.
    foreignKey({
      name: "comments_ws_guest_identity_fk",
      columns: [table.workspaceId, table.guestIdentityId],
      foreignColumns: [guestIdentities.workspaceId, guestIdentities.id],
    }),
    foreignKey({
      name: "comments_ws_client_fk",
      columns: [table.workspaceId, table.clientId],
      foreignColumns: [clients.workspaceId, clients.id],
    }),
    check(
      "comments_one_author",
      sql`(${table.authorUserId} IS NULL) <> (${table.guestIdentityId} IS NULL)`,
    ),
    check("comments_audience_check", sql`${table.audience} IN (${oneOf(COMMENT_AUDIENCES)})`),
    check(
      "comments_subject_check",
      sql`num_nonnulls(${table.versionId}, ${table.taskId}, ${table.scriptId}, ${table.storyboardId}, ${table.canvasId}) = 1
        AND (${table.canvasId} IS NOT NULL OR num_nonnulls(${table.canvasPublicationId}, ${table.canvasItemId}, ${table.canvasOrdinal}, ${table.pinX}, ${table.pinY}, ${table.pinSpace}) = 0)
        AND num_nonnulls(${table.pinX}, ${table.pinY}, ${table.pinSpace}) IN (0, 3)
        AND (${table.versionId} IS NOT NULL OR num_nonnulls(${table.frame}, ${table.frameEnd}) = 0)
        AND (${table.scriptId} IS NOT NULL OR num_nonnulls(${table.scriptVersionId}, ${table.scriptBlockId}) = 0)
        AND (${table.storyboardId} IS NOT NULL OR num_nonnulls(${table.storyboardVersionId}, ${table.storyboardFrameId}) = 0)
        AND (${table.scriptBlockId} IS NULL OR char_length(${table.scriptBlockId}) BETWEEN 1 AND ${sql.raw(String(SCRIPT_BLOCK_ID_LENGTH))})`,
    ),
    // A comment on a task, or on a live draft of a script or board, is the team's alone.
    check(
      "comments_client_subject_check",
      sql`${table.audience} <> 'client' OR num_nonnulls(${table.versionId}, ${table.scriptVersionId}, ${table.storyboardVersionId}, ${table.canvasPublicationId}) = 1`,
    ),
    check("comments_pin_space_check", sql`${table.pinSpace} IN (${oneOf(CANVAS_PIN_SPACES)})`),
    // On a card 0..1 of it, on the board its own units. NaN sorts above every number, so both refuse it.
    check(
      "comments_pin_range_check",
      sql`(${table.pinSpace} <> 'item' OR (${table.pinX} BETWEEN 0 AND 1 AND ${table.pinY} BETWEEN 0 AND 1))
        AND (${table.pinSpace} <> 'board' OR (abs(${table.pinX}) <= ${sql.raw(String(CANVAS_COORDINATE_MAX))} AND abs(${table.pinY}) <= ${sql.raw(String(CANVAS_COORDINATE_MAX))}))`,
    ),
    check("comments_canvas_ordinal_check", sql`${table.canvasOrdinal} >= 0`),
    check("comments_guest_name_check", guestNameOnlyIf(sql`${table.guestIdentityId} IS NOT NULL`, table.guestName)),
    index("comments_workspace_canvas_created_idx")
      .on(table.workspaceId, table.canvasId, table.createdAt)
      .where(sql`${table.canvasId} IS NOT NULL`),
    foreignKey({
      name: "comments_ws_about_fk",
      columns: [table.workspaceId, table.aboutCommentId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    // A thread about a client's note is the team's: no client reads it, and no change of audience hands it over.
    check("comments_about_internal_check", sql`${table.aboutCommentId} IS NULL OR ${table.audience} = 'internal'`),
    uniqueIndex("comments_ws_about_uidx")
      .on(table.workspaceId, table.aboutCommentId)
      .where(sql`${table.aboutCommentId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    index("comments_workspace_version_frame_idx").on(
      table.workspaceId,
      table.versionId,
      table.frame,
    ),
    index("comments_workspace_task_created_idx")
      .on(table.workspaceId, table.taskId, table.createdAt)
      .where(sql`${table.taskId} IS NOT NULL`),
    index("comments_workspace_script_created_idx")
      .on(table.workspaceId, table.scriptId, table.createdAt)
      .where(sql`${table.scriptId} IS NOT NULL`),
    index("comments_workspace_storyboard_created_idx")
      .on(table.workspaceId, table.storyboardId, table.createdAt)
      .where(sql`${table.storyboardId} IS NOT NULL`),
  ],
);

/** Who a comment names. The row is why they are told; it gives no access to anything. */
export const commentMentions = pgTable(
  "comment_mentions",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    commentId: text("comment_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.commentId, table.userId] }),
    foreignKey({
      name: "comment_mentions_ws_comment_fk",
      columns: [table.workspaceId, table.commentId],
      foreignColumns: [comments.workspaceId, comments.id],
    }).onDelete("cascade"),
    index("comment_mentions_ws_user_created_idx").on(table.workspaceId, table.userId, table.createdAt),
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
      .references(() => versions.id, { onDelete: "cascade" }),
    commentId: text("comment_id").references(() => comments.id, {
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
    check(
      "video_annotations_elements_check",
      sql`CASE WHEN jsonb_typeof(${table.elements}) = 'array' THEN jsonb_array_length(${table.elements}) <= ${sql.raw(String(FRAME_DRAWING_ELEMENTS_MAX))} AND octet_length(${table.elements}::text) <= ${sql.raw(String(FRAME_DRAWING_BYTES))} ELSE false END`,
    ),
    foreignKey({
      name: "video_annotations_ws_version_fk",
      columns: [table.workspaceId, table.versionId],
      foreignColumns: [versions.workspaceId, versions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "video_annotations_ws_comment_fk",
      columns: [table.workspaceId, table.commentId],
      foreignColumns: [comments.workspaceId, comments.id],
    }).onDelete("cascade"),
    index("video_annotations_workspace_version_ts_idx").on(
      table.workspaceId,
      table.versionId,
      table.timestampMs,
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
    /**
     * The key the token was derived with, so the link can be written again for
     * a mail or "Copy link". Null for a random token, which nobody can rebuild.
     */
    tokenKeyId: text("token_key_id"),
    /** Which typed columns hold the scope: see `share_links_scope_check`. */
    scopeType: text("scope_type").$type<StoredLinkScope>().notNull(),
    mode: text("mode").$type<ShareLinkMode>().notNull().default("review"),
    deliverableId: text("deliverable_id").references(() => deliverables.id, {
      onDelete: "cascade",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    folderName: text("folder_name"),
    scriptId: text("script_id"),
    storyboardId: text("storyboard_id"),
    canvasId: text("canvas_id"),
    passcodeHash: text("passcode_hash"),
    /** How `passcode_hash` was made; null when there is no passcode. Old links: `sha256`. */
    passcodeAlgo: text("passcode_algo").$type<PasscodeAlgo>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    label: text("label"),
    canComment: boolean("can_comment").notNull().default(true),
    /** Opt-in: a link approves only when the creator says so (§7.1). */
    canApprove: boolean("can_approve").notNull().default(false),
    canDownload: boolean("can_download").notNull().default(false),
    /** `expired` is derived from `expires_at`, never stored. */
    status: text("status").$type<ShareLinkStoredStatus>().notNull().default("active"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("share_links_ws_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "share_links_ws_deliverable_fk",
      columns: [table.workspaceId, table.deliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "share_links_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "share_links_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "share_links_ws_canvas_fk",
      columns: [table.workspaceId, table.canvasId],
      foreignColumns: [canvases.workspaceId, canvases.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "share_links_ws_storyboard_fk",
      columns: [table.workspaceId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.id],
    }).onDelete("cascade"),
    check(
      "share_links_status_check",
      sql`${table.status} IN (${oneOf(SHARE_LINK_STORED_STATUSES)})`,
    ),
    check(
      "share_links_scope_type_check",
      sql`${table.scopeType} IN (${oneOf(STORED_LINK_SCOPES)})`,
    ),
    check("share_links_label_check", sql`char_length(btrim(${table.label})) BETWEEN 1 AND ${sql.raw(String(SHARE_LINK_LABEL_LENGTH))}`),
    check(
      "share_links_passcode_algo_check",
      sql`CASE WHEN ${table.passcodeHash} IS NULL THEN ${table.passcodeAlgo} IS NULL
        ELSE ${table.passcodeAlgo} IS NOT NULL AND ${table.passcodeAlgo} IN (${oneOf(PASSCODE_ALGOS)}) END`,
    ),
    // A deliverable link may also name its project; folder and project links never name a deliverable.
    // A script or storyboard link names it alone; a script: the script may join another project later.
    check(
      "share_links_scope_check",
      sql`CASE ${table.scopeType}
        WHEN 'deliverable' THEN ${table.deliverableId} IS NOT NULL AND ${table.folderName} IS NULL AND ${table.scriptId} IS NULL AND ${table.storyboardId} IS NULL AND ${table.canvasId} IS NULL
        WHEN 'folder' THEN ${table.projectId} IS NOT NULL AND ${table.folderName} IS NOT NULL AND ${table.deliverableId} IS NULL AND ${table.scriptId} IS NULL AND ${table.storyboardId} IS NULL AND ${table.canvasId} IS NULL
        WHEN 'project' THEN ${table.projectId} IS NOT NULL AND ${table.folderName} IS NULL AND ${table.deliverableId} IS NULL AND ${table.scriptId} IS NULL AND ${table.storyboardId} IS NULL AND ${table.canvasId} IS NULL
        WHEN 'script' THEN ${table.scriptId} IS NOT NULL AND num_nonnulls(${table.deliverableId}, ${table.projectId}, ${table.folderName}, ${table.storyboardId}, ${table.canvasId}) = 0
        WHEN 'storyboard' THEN ${table.storyboardId} IS NOT NULL AND num_nonnulls(${table.deliverableId}, ${table.projectId}, ${table.folderName}, ${table.scriptId}, ${table.canvasId}) = 0
        WHEN 'canvas' THEN ${table.canvasId} IS NOT NULL AND num_nonnulls(${table.deliverableId}, ${table.projectId}, ${table.folderName}, ${table.scriptId}, ${table.storyboardId}) = 0
        ELSE false END`,
    ),
    index("share_links_workspace_deliverable_idx").on(table.workspaceId, table.deliverableId),
    index("share_links_workspace_project_idx").on(
      table.workspaceId,
      table.projectId,
    ),
    index("share_links_workspace_canvas_idx")
      .on(table.workspaceId, table.canvasId)
      .where(sql`${table.canvasId} IS NOT NULL`),
    index("share_links_workspace_storyboard_idx")
      .on(table.workspaceId, table.storyboardId)
      .where(sql`${table.storyboardId} IS NOT NULL`),
    index("share_links_workspace_script_idx")
      .on(table.workspaceId, table.scriptId)
      .where(sql`${table.scriptId} IS NOT NULL`),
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
      .default("per_deliverable"),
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
    check(
      "editor_comp_profiles_rate_mode_check",
      sql`${table.rateMode} IN (${oneOf(PAYOUT_RATE_MODES)})`,
    ),
  ],
);

export const editorLedgerEntries = pgTable(
  "editor_ledger_entries",
  {
    id: text("id").primaryKey(),
    // Invariant 14: no foreign key may delete or rewrite a ledger row. Every
    // reference is NO ACTION, so deleting what a row points at fails instead
    // (referential actions run as the table owner and would bypass the
    // REVOKE UPDATE, DELETE on `app_runtime`).
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    editorUserId: text("editor_user_id")
      .notNull()
      .references(() => users.id),
    projectId: text("project_id").references(() => projects.id),
    taskId: text("task_id").references(() => tasks.id),
    /** D6 per-deliverable earning. */
    deliverableId: text("deliverable_id"),
    /** Final request that triggered the earning. */
    reviewRequestId: text("review_request_id"),
    entryType: text("entry_type").$type<LedgerEntryType>().notNull(),
    /** Rate mode an automatic earning accrued under; null for manual entries. */
    accrualMode: text("accrual_mode").$type<PayoutRateMode>(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    note: text("note").notNull(),
    createdById: text("created_by_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // editor_ledger_entries_ws_project_fk, editor_ledger_entries_ws_task_fk:
    // composite, NO ACTION, raw SQL (0008, made NO ACTION in 0017).
    foreignKey({
      name: "editor_ledger_entries_ws_deliverable_fk",
      columns: [table.workspaceId, table.deliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.id],
    }),
    foreignKey({
      name: "editor_ledger_entries_ws_review_request_fk",
      columns: [table.workspaceId, table.reviewRequestId],
      foreignColumns: [reviewRequests.workspaceId, reviewRequests.id],
    }),
    check(
      "editor_ledger_accrual_mode_check",
      sql`${table.accrualMode} IN (${oneOf(PAYOUT_RATE_MODES)})`,
    ),
    // D6 / §6.7: one automatic earning per deliverable, or per (task, editor).
    uniqueIndex("editor_ledger_earning_deliverable_uidx")
      .on(table.workspaceId, table.deliverableId)
      .where(
        sql`${table.entryType} = 'earning' AND ${table.accrualMode} = 'per_deliverable'`,
      ),
    uniqueIndex("editor_ledger_earning_task_uidx")
      .on(table.workspaceId, table.taskId, table.editorUserId)
      .where(sql`${table.entryType} = 'earning' AND ${table.accrualMode} = 'per_task'`),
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

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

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
    /** The company a client channel was made for, and the only one that reads it. Its project may move. */
    clientId: text("client_id"),
    createdById: text("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** The `seq` of the newest message: moved by the `messages_assign_seq` trigger (raw SQL, 0031). */
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    /** The one default channel of its kind for a project. */
    isDefault: boolean("is_default").notNull().default(false),
    /** The sorted user ids of a direct message, so that two people have one. */
    dmKey: text("dm_key"),
    permissionEpoch: integer("permission_epoch").notNull().default(0),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("channels_kind_check", sql`${table.kind} IN (${oneOf(CHANNEL_KINDS)})`),
    check("channels_project_check", sql`(${table.kind} IN ('project', 'client')) = (${table.projectId} IS NOT NULL)`),
    check("channels_client_check", sql`(${table.kind} = 'client') = (${table.clientId} IS NOT NULL)`),
    check("channels_dm_key_check", sql`${table.dmKey} IS NULL OR ${table.kind} = 'dm'`),
    uniqueIndex("channels_ws_dm_key_uidx").on(table.workspaceId, table.dmKey).where(sql`${table.dmKey} IS NOT NULL`),
    uniqueIndex("channels_default_uidx").on(table.workspaceId, table.projectId, table.kind, sql`coalesce(${table.clientId}, '')`).where(sql`${table.isDefault}`),
    index("channels_ws_kind_idx").on(table.workspaceId, table.kind),
    index("channels_ws_project_idx").on(table.workspaceId, table.projectId),
    unique("channels_ws_id_key").on(table.workspaceId, table.id),
    foreignKey({
      name: "channels_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "channels_ws_client_fk",
      columns: [table.workspaceId, table.clientId],
      foreignColumns: [clients.workspaceId, clients.id],
    }),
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
    /** Never goes back. */
    lastReadSeq: bigint("last_read_seq", { mode: "number" }).notNull().default(0),
    notify: text("notify").$type<ChannelNotify>().notNull().default("mentions"),
    leftAt: timestamp("left_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("channel_members_channel_user_uidx").on(
      table.channelId,
      table.userId,
    ),
    index("channel_members_ws_user_idx").on(table.workspaceId, table.userId),
    check("channel_members_notify_check", sql`${table.notify} IN (${oneOf(CHANNEL_NOTIFY)})`),
    foreignKey({
      name: "channel_members_ws_channel_fk",
      columns: [table.workspaceId, table.channelId],
      foreignColumns: [channels.workspaceId, channels.id],
    }).onDelete("cascade"),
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
    /** Its place in the channel. 0 on insert: the trigger takes the channel row and gives the next. */
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
    /** The sender's own id for it, so that a repeated send makes one message. */
    clientMessageId: text("client_message_id"),
    /** The body with its mentions as ids; null on rows written before 0031. */
    bodyJson: jsonb("body_json").$type<Record<string, unknown>>(),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('simple', body)`),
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
    unique("messages_channel_seq_key").on(table.channelId, table.seq),
    unique("messages_channel_author_client_key").on(table.channelId, table.authorUserId, table.clientMessageId),
    index("messages_search_idx").using("gin", table.search),
    index("messages_ws_thread_idx").on(table.workspaceId, table.channelId, table.threadParentId).where(sql`${table.threadParentId} IS NOT NULL`),
    check("messages_body_check", sql`char_length(${table.body}) <= ${sql.raw(String(MESSAGE_BODY_LENGTH))}`),
    check("messages_client_message_id_check", sql`char_length(${table.clientMessageId}) BETWEEN 1 AND ${sql.raw(String(CLIENT_MESSAGE_ID_LENGTH))}`),
    unique("messages_ws_id_key").on(table.workspaceId, table.id),
    unique("messages_ws_channel_id_id_key").on(table.workspaceId, table.channelId, table.id),
    foreignKey({
      name: "messages_ws_channel_fk",
      columns: [table.workspaceId, table.channelId],
      foreignColumns: [channels.workspaceId, channels.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "messages_ws_thread_parent_fk",
      columns: [table.workspaceId, table.channelId, table.threadParentId],
      foreignColumns: [table.workspaceId, table.channelId, table.id],
    }),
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
    /** Who caused it, as the event actor (§6.4). */
    actor: jsonb("actor").$type<Record<string, unknown>>(),
    projectId: text("project_id"),
    targetType: text("target_type"),
    targetId: text("target_id"),
    targetUrl: text("target_url"),
    action: text("action"),
    groupKey: text("group_key"),
    /** The newer row this one was folded into (F10); null for a row that stands in the Inbox itself. */
    groupedIntoId: text("grouped_into_id"),
    /** Unread while null. */
    readAt: timestamp("read_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    emailSentAt: timestamp("email_sent_at", { withTimezone: true }),
    /** The outbox event that produced it (A8); null for direct sends. */
    sourceEventId: bigint("source_event_id", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One Inbox row per recipient, event and type, even if a consumer runs twice.
    uniqueIndex("notifications_source_event_uidx")
      .on(table.workspaceId, table.userId, table.sourceEventId, table.type)
      .where(sql`${table.sourceEventId} IS NOT NULL`),
    foreignKey({
      name: "notifications_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    index("notifications_ws_user_read_idx").on(
      table.workspaceId,
      table.userId,
      table.readAt,
      table.createdAt,
    ),
    unique("notifications_ws_user_id_key").on(table.workspaceId, table.userId, table.id),
    foreignKey({
      name: "notifications_grouped_into_fk",
      columns: [table.workspaceId, table.userId, table.groupedIntoId],
      foreignColumns: [table.workspaceId, table.userId, table.id],
    }).onDelete("cascade"),
    check("notifications_not_into_itself", sql`${table.groupedIntoId} <> ${table.id}`),
    // The Inbox list, its cursor and its unread count.
    index("notifications_inbox_idx")
      .on(table.workspaceId, table.userId, table.createdAt, table.id)
      .where(sql`${table.archivedAt} IS NULL AND ${table.groupedIntoId} IS NULL`),
    index("notifications_grouped_into_idx")
      .on(table.workspaceId, table.groupedIntoId)
      .where(sql`${table.groupedIntoId} IS NOT NULL`),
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
    /** IANA name; null means the workspace's zone. */
    timeZone: text("time_zone"),
    /** The last local day a digest went out: what keeps a second one from going that day. */
    digestSentFor: date("digest_sent_for", { mode: "string" }),
    unsubscribeToken: text("unsubscribe_token").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("notification_prefs_ws_user_uidx").on(
      table.workspaceId,
      table.userId,
    ),
    check("notification_preferences_time_zone_check", sql`char_length(${table.timeZone}) BETWEEN 1 AND ${sql.raw(String(TIME_ZONE_LENGTH))}`),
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
    check("message_reactions_emoji_check", sql`${table.emoji} IN (${oneOf(CHAT_REACTION_EMOJIS)})`),
    foreignKey({
      name: "message_reactions_ws_message_fk",
      columns: [table.workspaceId, table.messageId],
      foreignColumns: [messages.workspaceId, messages.id],
    }).onDelete("cascade"),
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
    /** The document as base64 text: the old column, read only where `yjs_state_bin` is null. */
    yjsState: text("yjs_state"),
    yjsStateBin: bytes("yjs_state_bin"),
    plainText: text("plain_text").notNull().default(""),
    /** The old list; `script_members` replaces it. */
    allowedUserIds: jsonb("allowed_user_ids").$type<string[]>().notNull().default([]),
    convertedProjectId: text("converted_project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    productionStatus: text("production_status").$type<ScriptProductionStatus>().notNull().default("idea"),
    /** Place among the ideas of its status; null until someone orders them. */
    ideaPosition: orderKey("idea_position"),
    targetPlatform: text("target_platform"),
    targetDurationSeconds: integer("target_duration_seconds"),
    hook: text("hook"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("scripts_ws_visibility_idx").on(table.workspaceId, table.visibility),
    index("scripts_ws_project_idx").on(table.workspaceId, table.projectId),
    index("scripts_ws_updated_idx").on(table.workspaceId, table.updatedAt, table.id),
    unique("scripts_ws_id_key").on(table.workspaceId, table.id),
    // For `rr_script_project_consistent`: a script with a review request never changes project.
    unique("scripts_ws_project_id_key").on(table.workspaceId, table.projectId, table.id),
    check("scripts_production_status_check", sql`${table.productionStatus} IN (${oneOf(SCRIPT_PRODUCTION_STATUSES)})`),
    check("scripts_target_platform_check", upTo(table.targetPlatform, SCRIPT_PLATFORM_LENGTH)),
    check("scripts_hook_check", upTo(table.hook, SCRIPT_HOOK_LENGTH)),
    check(
      "scripts_target_duration_check",
      sql`${table.targetDurationSeconds} BETWEEN 1 AND ${sql.raw(String(SCRIPT_MAX_DURATION_SECONDS))}`,
    ),
    // scripts_ws_project_fk, scripts_ws_converted_project_fk: ON DELETE SET NULL (col), raw SQL in 0008.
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
    /** What the script was called when this was made: a later name of it is not for those outside. */
    title: text("title").notNull(),
    label: text("label").notNull(),
    reason: text("reason").$type<ScriptVersionReason>().notNull().default("manual"),
    yjsState: text("yjs_state"),
    plainText: text("plain_text").notNull().default(""),
    /** The document as blocks, fixed when it is published. Null in versions made before 0027. */
    content: jsonb("content").$type<unknown[]>(),
    reviewStatus: text("review_status").$type<ReviewStatus>().notNull().default("draft"),
    isClientVisible: boolean("is_client_visible").notNull().default(false),
    clientDownloadEnabled: boolean("client_download_enabled").notNull().default(false),
    ...versionColumns(),
    createdByUserId: text("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("script_versions_script_number_key").on(table.scriptId, table.versionNumber),
    unique("script_versions_ws_id_key").on(table.workspaceId, table.id),
    unique("script_versions_ws_script_id_key").on(table.workspaceId, table.scriptId, table.id),
    check("script_versions_review_status_check", sql`${table.reviewStatus} IN (${oneOf(REVIEW_STATUSES)})`),
    foreignKey({
      name: "script_versions_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
  ],
);

/** The people a `restricted` script is shared with. Leaving the workspace takes them off. */
export const scriptMembers = pgTable(
  "script_members",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scriptId: text("script_id").notNull(),
    userId: text("user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.scriptId, table.userId] }),
    index("script_members_user_idx").on(table.workspaceId, table.userId),
    foreignKey({
      name: "script_members_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "script_members_ws_user_fk",
      columns: [table.workspaceId, table.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
  ],
);

export const scriptTemplates = pgTable(
  "script_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    /** The document as blocks, as in `script_versions.content`. */
    content: jsonb("content").$type<unknown[]>().notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("script_templates_id_uuid_check", table.id),
    uniqueIndex("script_templates_name_uidx").on(table.workspaceId, sql`lower(${table.name})`),
    check(
      "script_templates_name_check",
      sql`char_length(btrim(${table.name})) BETWEEN 1 AND ${sql.raw(String(SCRIPT_TEMPLATE_NAME_LENGTH))}`,
    ),
    check("script_templates_description_check", upTo(table.description, SCRIPT_TEMPLATE_DESCRIPTION_LENGTH)),
    check("script_templates_content_check", sql`jsonb_typeof(${table.content}) = 'array'`),
  ],
);

/** A scene or shot of a script and the task made for it. */
export const scriptBlockTasks = pgTable(
  "script_block_tasks",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scriptId: text("script_id").notNull(),
    blockId: text("block_id").notNull(),
    taskId: text("task_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scriptId, table.blockId, table.taskId] }),
    index("script_block_tasks_task_idx").on(table.workspaceId, table.taskId),
    check(
      "script_block_tasks_block_check",
      sql`char_length(${table.blockId}) BETWEEN 1 AND ${sql.raw(String(SCRIPT_BLOCK_ID_LENGTH))}`,
    ),
    foreignKey({
      name: "script_block_tasks_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "script_block_tasks_ws_task_fk",
      columns: [table.workspaceId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
  ],
);

/** Comments made before 0027; the worker copies them into `comments`. */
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
    foreignKey({
      name: "script_comments_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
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
    foreignKey({
      name: "script_approvals_ws_script_fk",
      columns: [table.workspaceId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.id],
    }).onDelete("cascade"),
    // script_approvals_ws_version_fk: ON DELETE SET NULL (version_id), raw SQL in 0008.
  ],
);

/**
 * Transactional outbox (ARCHITECTURE §6.4, §7.2). A row is written in the same
 * transaction as the state change it describes; the worker relay claims rows
 * with SKIP LOCKED and publishes them to the consumer queues.
 */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    /** D18 exception: bigint identity, so polling follows commit order closely. */
    id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    /** The aggregate row's `event_seq` after the command's update. */
    aggregateSeq: integer("aggregate_seq").notNull(),
    actor: jsonb("actor").$type<{ kind: string; id: string } | null>(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<OutboxEventStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    lastError: text("last_error"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    check("outbox_events_status_check", sql`${table.status} IN (${oneOf(OUTBOX_EVENT_STATUSES)})`),
    // The relay's poll: pending rows, and claimed rows whose claim ran out.
    index("outbox_pending")
      .on(table.nextAttemptAt, table.id)
      .where(sql`${table.status} IN ('pending', 'claimed')`),
    index("outbox_events_occurred_idx").on(table.occurredAt),
    index("outbox_events_aggregate_idx").on(table.aggregateType, table.aggregateId),
  ],
);

/**
 * Consumer deduplication (§6.5). Not a tenant table (Invariant 1): reached only
 * through the consumer helpers in `@repo/db`.
 */
export const processedEvents = pgTable(
  "processed_events",
  {
    consumer: text("consumer").notNull(),
    eventId: bigint("event_id", { mode: "bigint" }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "processed_events_pkey", columns: [table.consumer, table.eventId] })],
);

/** One row per email an event sends (§6.5); its id is the provider idempotency key. */
export const emailDeliveries = pgTable(
  "email_deliveries",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Null only for a guest's code, which must not sit in the outbox. */
    eventId: bigint("event_id", { mode: "bigint" }),
    /** The link a guest was written to about, so its registry entry can show a mail that failed. */
    shareLinkId: text("share_link_id"),
    recipientKind: text("recipient_kind").$type<EmailRecipientKind>().notNull(),
    /** A user id, or a lowercased address for `email`; addresses of users are read at send time. */
    recipient: text("recipient").notNull(),
    template: text("template").notNull(),
    status: text("status").$type<EmailDeliveryStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    providerMessageId: text("provider_message_id"),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("email_deliveries_id_uuid_check", table.id),
    unique("email_deliveries_ws_id_key").on(table.workspaceId, table.id),
    uniqueIndex("email_deliveries_once_uidx").on(table.eventId, table.recipient, table.template),
    check("email_deliveries_status_check", sql`${table.status} IN (${oneOf(EMAIL_DELIVERY_STATUSES)})`),
    check(
      "email_deliveries_recipient_kind_check",
      sql`${table.recipientKind} IN (${oneOf(EMAIL_RECIPIENT_KINDS)})`,
    ),
    index("email_deliveries_status_idx").on(table.status, table.updatedAt),
    check("email_deliveries_event_check", sql`${table.eventId} IS NOT NULL OR ${table.template} = ${oneOf([GUEST_CODE_TEMPLATE])}`),
    foreignKey({
      name: "email_deliveries_ws_share_link_fk",
      columns: [table.workspaceId, table.shareLinkId],
      foreignColumns: [shareLinks.workspaceId, shareLinks.id],
    }).onDelete("cascade"),
    index("email_deliveries_share_link_idx")
      .on(table.workspaceId, table.shareLinkId)
      .where(sql`${table.shareLinkId} IS NOT NULL`),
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
    /** The day's allowance, for the usage line. Old days have none and are never billed. */
    quotaBytes: bigint("quota_bytes", { mode: "number" }),
    overageEnabled: boolean("overage_enabled"),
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
    eventId: text("event_id").notNull(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    /** When the provider says the event happened; orders subscription toggles. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
    /** What the message did. */
    outcome: text("outcome"),
    attemptId: text("attempt_id"),
  },
  // An event id is the provider's: two providers may use the same one.
  (table) => [
    uniqueIndex("billing_webhook_events_provider_event_uidx").on(table.provider, table.eventId),
    check("billing_webhook_events_outcome_check", sql`char_length(${table.outcome}) <= ${sql.raw(String(WEBHOOK_OUTCOME_LENGTH))}`),
  ],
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
    /** Set on a storage purchase: the GB granted when it is paid. Never dunned. */
    storageGb: integer("storage_gb"),
    /** Set by a platform admin: the workspace is not locked for this invoice before then. */
    graceUntil: timestamp("grace_until", { withTimezone: true }),
    /** Kept when a voided invoice is paid after all (`paidAfterVoid`). */
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    /** Platform data, as the payment's reference and recorder are: never shown to the workspace. */
    voidReason: text("void_reason"),
    paymentMethod: text("payment_method").$type<InvoicePaymentMethod>(),
    paymentReference: text("payment_reference"),
    recordedById: text("recorded_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    kind: text("kind").$type<InvoiceKind>().notNull().default("plan"),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    /** Null on invoices written before numbering. */
    number: text("number"),
    taxCents: integer("tax_cents").notNull().default(0),
  },
  (table) => [
    index("workspace_invoices_ws_status_idx").on(table.workspaceId, table.status),
    unique("workspace_invoices_ws_id_key").on(table.workspaceId, table.id),
    uniqueIndex("workspace_invoices_number_uidx").on(table.number),
    // One invoice per workspace, kind and period, for ever, voided ones included.
    uniqueIndex("workspace_invoices_period_uidx").on(table.workspaceId, table.kind, table.periodStart).where(sql`${table.periodStart} IS NOT NULL`),
    check("workspace_invoices_kind_check", sql`${table.kind} IN (${oneOf(INVOICE_KINDS)})`),
    check("workspace_invoices_storage_kind_check", sql`(${table.kind} = 'storage') = (${table.storageGb} IS NOT NULL)`),
    check("workspace_invoices_period_check", sql`(${table.periodStart} IS NULL) = (${table.periodEnd} IS NULL) AND (${table.periodEnd} IS NULL OR ${table.periodEnd} >= ${table.periodStart})`),
    check("workspace_invoices_number_check", sql`char_length(${table.number}) <= ${sql.raw(String(INVOICE_NUMBER_LENGTH))}`),
    check("workspace_invoices_tax_check", sql`${table.taxCents} >= 0`),
    check("workspace_invoices_currency_check", sql`${table.currency} IN (${oneOf(BILLING_CURRENCIES)})`),
    check("workspace_invoices_storage_gb_check", sql`${table.storageGb} BETWEEN 1 AND 1000`),
    check("workspace_invoices_grace_check", sql`${table.graceUntil} IS NULL OR ${table.graceUntil} > ${table.dueAt}`),
    check("workspace_invoices_voided_check", sql`${table.status} <> 'void' OR ${table.voidedAt} IS NOT NULL`),
    check("workspace_invoices_void_reason_check", sql`char_length(${table.voidReason}) <= ${sql.raw(String(VOID_REASON_LENGTH))}`),
    check("workspace_invoices_payment_method_check", sql`${table.paymentMethod} IN (${oneOf(INVOICE_PAYMENT_METHODS)})`),
    check("workspace_invoices_payment_reference_check", sql`char_length(${table.paymentReference}) <= ${sql.raw(String(PAYMENT_REFERENCE_LENGTH))}`),
  ],
);

export const workspaceInvoiceLines = pgTable(
  "workspace_invoice_lines",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id").notNull(),
    position: integer("position").notNull(),
    kind: text("kind").$type<InvoiceLineKind>().notNull(),
    description: text("description").notNull(),
    quantity: bigint("quantity", { mode: "number" }).notNull().default(1),
    amountCents: integer("amount_cents").notNull(),
    /** How the amount was reached: days measured, average, price. */
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    uniqueIndex("workspace_invoice_lines_position_uidx").on(table.invoiceId, table.position),
    check("workspace_invoice_lines_amount_check", sql`${table.amountCents} >= 0`),
    check("workspace_invoice_lines_kind_check", sql`${table.kind} IN (${oneOf(INVOICE_LINE_KINDS)})`),
    check("workspace_invoice_lines_description_check", sql`char_length(${table.description}) <= ${sql.raw(String(INVOICE_LINE_DESCRIPTION_LENGTH))}`),
    foreignKey({
      name: "workspace_invoice_lines_ws_invoice_fk",
      columns: [table.workspaceId, table.invoiceId],
      foreignColumns: [workspaceInvoices.workspaceId, workspaceInvoices.id],
    }).onDelete("cascade"),
  ],
);

export const billingPaymentAttempts = pgTable(
  "billing_payment_attempts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id").notNull(),
    provider: text("provider").$type<BillingProviderName>().notNull(),
    externalId: text("external_id"),
    externalPaymentId: text("external_payment_id"),
    status: text("status").$type<PaymentAttemptStatus>().notNull().default("creating"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    url: text("url"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    failureCode: text("failure_code"),
    /** The provider said it was paid and no signed message has arrived. Never a payment by itself. */
    providerPaidSeenAt: timestamp("provider_paid_seen_at", { withTimezone: true }),
    outcome: text("outcome").$type<PaymentAttemptOutcome>(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedById: text("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
    resolutionNote: text("resolution_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("billing_payment_attempts_external_uidx").on(table.provider, table.externalId),
    uniqueIndex("billing_payment_attempts_one_live_uidx").on(table.invoiceId).where(sql`${table.status} IN ('creating', 'open')`),
    index("billing_payment_attempts_invoice_idx").on(table.workspaceId, table.invoiceId),
    index("billing_payment_attempts_payment_idx").on(table.provider, table.externalPaymentId),
    check("billing_payment_attempts_amount_check", sql`${table.amountCents} >= 0`),
    check("billing_payment_attempts_provider_check", sql`${table.provider} IN ('stripe', 'razorpay')`),
    check("billing_payment_attempts_status_check", sql`${table.status} IN (${oneOf(PAYMENT_ATTEMPT_STATUSES)})`),
    check("billing_payment_attempts_outcome_check", sql`${table.outcome} IN (${oneOf(PAYMENT_ATTEMPT_OUTCOMES)})`),
    check("billing_payment_attempts_currency_check", sql`${table.currency} IN (${oneOf(BILLING_CURRENCIES)})`),
    check("billing_payment_attempts_open_check", sql`${table.status} <> 'open' OR (${table.externalId} IS NOT NULL AND ${table.url} IS NOT NULL AND ${table.expiresAt} IS NOT NULL)`),
    check("billing_payment_attempts_note_check", sql`char_length(${table.resolutionNote}) <= ${sql.raw(String(RESOLUTION_NOTE_LENGTH))}`),
    foreignKey({
      name: "billing_payment_attempts_ws_invoice_fk",
      columns: [table.workspaceId, table.invoiceId],
      foreignColumns: [workspaceInvoices.workspaceId, workspaceInvoices.id],
    }).onDelete("cascade"),
  ],
);

export const workspaceBillingProfiles = pgTable(
  "workspace_billing_profiles",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    automatic: boolean("automatic").notNull().default(false),
    /** Chosen when automation is first switched on; never changes after that. */
    periodDay: integer("period_day"),
    nextPeriodStart: date("next_period_start", { mode: "string" }),
    taxRateBp: integer("tax_rate_bp").notNull().default(0),
    legalName: text("legal_name").notNull().default(""),
    address: text("address").notNull().default(""),
    country: text("country").notNull().default(""),
    taxNumber: text("tax_number").notNull().default(""),
    rowVersion: integer("row_version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_billing_profiles_ws_uidx").on(table.workspaceId),
    check("workspace_billing_profiles_day_check", sql`${table.periodDay} BETWEEN 1 AND ${sql.raw(String(MAX_PERIOD_DAY))}`),
    check("workspace_billing_profiles_automatic_check", sql`NOT ${table.automatic} OR (${table.periodDay} IS NOT NULL AND ${table.nextPeriodStart} IS NOT NULL)`),
    check("workspace_billing_profiles_tax_check", sql`${table.taxRateBp} BETWEEN 0 AND ${sql.raw(String(MAX_TAX_RATE_BP))}`),
    check("workspace_billing_profiles_name_check", sql`char_length(${table.legalName}) <= ${sql.raw(String(BILLING_NAME_LENGTH))}`),
    check("workspace_billing_profiles_address_check", sql`char_length(${table.address}) <= ${sql.raw(String(BILLING_ADDRESS_LENGTH))}`),
    check("workspace_billing_profiles_country_check", sql`char_length(${table.country}) <= 2`),
    check("workspace_billing_profiles_tax_number_check", sql`char_length(${table.taxNumber}) <= ${sql.raw(String(BILLING_TAX_NUMBER_LENGTH))}`),
  ],
);

export const billingReceipts = pgTable(
  "billing_receipts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    invoiceId: text("invoice_id").notNull(),
    number: text("number").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    /** Seller and buyer as they were on the day. */
    seller: jsonb("seller").$type<Record<string, string>>().notNull(),
    buyer: jsonb("buyer").$type<Record<string, string>>().notNull(),
  },
  (table) => [
    uniqueIndex("billing_receipts_invoice_uidx").on(table.invoiceId),
    uniqueIndex("billing_receipts_number_uidx").on(table.number),
    check("billing_receipts_number_check", sql`char_length(${table.number}) <= ${sql.raw(String(INVOICE_NUMBER_LENGTH))}`),
    foreignKey({
      name: "billing_receipts_ws_invoice_fk",
      columns: [table.workspaceId, table.invoiceId],
      foreignColumns: [workspaceInvoices.workspaceId, workspaceInvoices.id],
    }).onDelete("cascade"),
  ],
);

/** Platform data: consecutive numbers per series and year. A row, not a sequence: a sequence leaves gaps. */
export const billingDocumentCounters = pgTable(
  "billing_document_counters",
  {
    series: text("series").notNull(),
    year: integer("year").notNull(),
    lastNumber: integer("last_number").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.series, table.year] }),
    check("billing_document_counters_series_check", sql`${table.series} IN ('INV', 'RCT')`),
    check("billing_document_counters_number_check", sql`${table.lastNumber} >= 0`),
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
    unique("studio_guides_ws_id_key").on(table.workspaceId, table.id),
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
    foreignKey({
      name: "guide_reads_ws_guide_fk",
      columns: [table.workspaceId, table.guideId],
      foreignColumns: [studioGuides.workspaceId, studioGuides.id],
    }).onDelete("cascade"),
  ],
);

/*
 * ---------------------------------------------------------------------------
 * Review, guest and upload tables (ARCHITECTURE §7.1, §7.2, §7.2b; A4.1).
 * Ids are text UUIDs with a CHECK (D18). Every parent reference is a composite
 * (workspace_id, x_id) key. History tables (review_requests, reviewers,
 * decisions) never cascade from their parents; the workspace FK still
 * cascades so a tenant can be removed.
 * ---------------------------------------------------------------------------
 */

/** D18: a text id must hold a UUID string (a declaration, so tables above may use it). */
function uuidCheck(name: string, column: AnyPgColumn) {
  return check(name, sql`${column} ~* ${sql.raw(`'${UUID_TEXT_PATTERN}'`)}`);
}

export const reviewRequests = pgTable(
  "review_requests",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    subjectKind: text("subject_kind").$type<ReviewSubjectKind>().notNull().default("version"),
    /** The subject, container first: the two columns of its kind are set and the others null (`rr_subject_check`). */
    deliverableId: text("deliverable_id"),
    versionId: text("version_id"),
    scriptId: text("script_id"),
    scriptVersionId: text("script_version_id"),
    storyboardId: text("storyboard_id"),
    storyboardVersionId: text("storyboard_version_id"),
    stage: text("stage").$type<ReviewStageValue>().notNull(),
    rule: text("rule").$type<ApprovalRuleValue>().notNull().default("any"),
    isFinal: boolean("is_final").notNull().default(false),
    status: text("status").$type<ReviewRequestState>().notNull().default("open"),
    /** Version review status restored when the request is cancelled. */
    statusBefore: text("status_before").$type<ReviewRequestStatusBefore>().notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    message: text("message"),
    /** The company the project was of when it was asked: who, outside the team, reads the request. */
    clientId: text("client_id"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("review_requests_id_uuid_check", table.id),
    check("review_requests_message_length_check", sql`char_length(${table.message}) <= 2000`),
    unique("rr_ws_id").on(table.workspaceId, table.id),
    foreignKey({
      name: "rr_ws_client_fk",
      columns: [table.workspaceId, table.clientId],
      foreignColumns: [clients.workspaceId, clients.id],
    }),
    // The version belongs to the deliverable, and the deliverable to the project.
    foreignKey({
      name: "rr_version_consistent",
      columns: [table.workspaceId, table.deliverableId, table.versionId],
      foreignColumns: [versions.workspaceId, versions.deliverableId, versions.id],
    }),
    foreignKey({
      name: "rr_deliverable_project_consistent",
      columns: [table.workspaceId, table.projectId, table.deliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.projectId, deliverables.id],
    }),
    foreignKey({
      name: "rr_script_version_consistent",
      columns: [table.workspaceId, table.scriptId, table.scriptVersionId],
      foreignColumns: [scriptVersions.workspaceId, scriptVersions.scriptId, scriptVersions.id],
    }),
    foreignKey({
      name: "rr_script_project_consistent",
      columns: [table.workspaceId, table.projectId, table.scriptId],
      foreignColumns: [scripts.workspaceId, scripts.projectId, scripts.id],
    }),
    foreignKey({
      name: "rr_storyboard_version_consistent",
      columns: [table.workspaceId, table.storyboardId, table.storyboardVersionId],
      foreignColumns: [storyboardVersions.workspaceId, storyboardVersions.storyboardId, storyboardVersions.id],
    }),
    foreignKey({
      name: "rr_storyboard_project_consistent",
      columns: [table.workspaceId, table.projectId, table.storyboardId],
      foreignColumns: [storyboards.workspaceId, storyboards.projectId, storyboards.id],
    }),
    check(
      "rr_subject_check",
      sql`CASE ${table.subjectKind}
        WHEN 'version' THEN num_nonnulls(${table.deliverableId}, ${table.versionId}) = 2 AND num_nonnulls(${table.scriptId}, ${table.scriptVersionId}, ${table.storyboardId}, ${table.storyboardVersionId}) = 0
        WHEN 'script_version' THEN num_nonnulls(${table.scriptId}, ${table.scriptVersionId}) = 2 AND num_nonnulls(${table.deliverableId}, ${table.versionId}, ${table.storyboardId}, ${table.storyboardVersionId}) = 0
        WHEN 'storyboard_version' THEN num_nonnulls(${table.storyboardId}, ${table.storyboardVersionId}) = 2 AND num_nonnulls(${table.deliverableId}, ${table.versionId}, ${table.scriptId}, ${table.scriptVersionId}) = 0
        ELSE false END`,
    ),
    check("review_requests_stage_check", sql`${table.stage} IN (${oneOf(REVIEW_STAGES)})`),
    check("review_requests_rule_check", sql`${table.rule} IN (${oneOf(APPROVAL_RULES)})`),
    check(
      "review_requests_status_check",
      sql`${table.status} IN (${oneOf(REVIEW_REQUEST_STATES)})`,
    ),
    check(
      "review_requests_status_before_check",
      sql`${table.statusBefore} IN (${oneOf(REVIEW_REQUEST_STATUS_BEFORE)})`,
    ),
    uniqueIndex("rr_one_open_per_version")
      .on(table.versionId)
      .where(sql`${table.status} = 'open'`),
    uniqueIndex("rr_one_open_per_script_version")
      .on(table.scriptVersionId)
      .where(sql`${table.status} = 'open'`),
    uniqueIndex("rr_one_open_per_storyboard_version")
      .on(table.storyboardVersionId)
      .where(sql`${table.status} = 'open'`),
    index("rr_storyboard_idx")
      .on(table.workspaceId, table.storyboardId)
      .where(sql`${table.storyboardId} IS NOT NULL`),
    index("rr_script_idx")
      .on(table.workspaceId, table.scriptId)
      .where(sql`${table.scriptId} IS NOT NULL`),
    index("rr_project_status").on(table.workspaceId, table.projectId, table.status),
  ],
);

export const reviewRequestReviewers = pgTable(
  "review_request_reviewers",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    requestId: text("request_id").notNull(),
    /** A member or client user; guests are matched by email after OTP verification. */
    userId: text("user_id").references(() => users.id),
    guestEmail: text("guest_email"),
    state: text("state").$type<ReviewerState>().notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("review_request_reviewers_id_uuid_check", table.id),
    unique("rrr_ws_req_id").on(table.workspaceId, table.requestId, table.id),
    foreignKey({
      name: "rrr_ws_request_fk",
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [reviewRequests.workspaceId, reviewRequests.id],
    }),
    check("rrr_state_check", sql`${table.state} IN (${oneOf(REVIEWER_STATES)})`),
    check("rrr_one_identity", sql`(${table.userId} IS NULL) <> (${table.guestEmail} IS NULL)`),
    check("rrr_guest_email_lower", sql`${table.guestEmail} = lower(${table.guestEmail})`),
    uniqueIndex("rrr_user")
      .on(table.requestId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    uniqueIndex("rrr_guest")
      .on(table.requestId, table.guestEmail)
      .where(sql`${table.guestEmail} IS NOT NULL`),
  ],
);

/** Immutable: the runtime DB role gets no UPDATE/DELETE on it (§7.3, A4.3). */
export const reviewDecisions = pgTable(
  "review_decisions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    requestId: text("request_id").notNull(),
    /** `review_request_reviewers.id` of the seat this decision fills. */
    reviewerId: text("reviewer_id").notNull(),
    decision: text("decision").$type<ReviewDecisionValue>().notNull(),
    reason: text("reason"),
    decidedByKind: text("decided_by_kind").$type<DecidedByKind>().notNull(),
    /** User id for members and clients, guest identity id for guests. */
    decidedById: text("decided_by_id").notNull(),
    /** The name of the session that decided; null for members and clients. */
    guestName: text("guest_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("review_decisions_id_uuid_check", table.id),
    check("review_decisions_reason_length_check", sql`char_length(${table.reason}) <= 2000`),
    foreignKey({
      name: "rd_request_fk",
      columns: [table.workspaceId, table.requestId],
      foreignColumns: [reviewRequests.workspaceId, reviewRequests.id],
    }),
    foreignKey({
      name: "rd_reviewer_fk",
      columns: [table.workspaceId, table.requestId, table.reviewerId],
      foreignColumns: [
        reviewRequestReviewers.workspaceId,
        reviewRequestReviewers.requestId,
        reviewRequestReviewers.id,
      ],
    }),
    check("rd_decision_check", sql`${table.decision} IN (${oneOf(REVIEW_DECISION_VALUES)})`),
    check(
      "rd_decided_by_kind_check",
      sql`${table.decidedByKind} IN (${oneOf(DECIDED_BY_KINDS)})`,
    ),
    check("rd_guest_name_check", guestNameOnlyIf(sql`${table.decidedByKind} = 'guest'`, table.guestName)),
    uniqueIndex("rd_once").on(table.requestId, table.reviewerId),
  ],
);

/** A guest reviewer on one share link (D10): may decide only once verified by OTP. */
export const guestIdentities = pgTable(
  "guest_identities",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    shareLinkId: text("share_link_id").notNull(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    otpHash: text("otp_hash"),
    otpExpiresAt: timestamp("otp_expires_at", { withTimezone: true }),
    otpAttempts: integer("otp_attempts").notNull().default(0),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    /** Set by "stop these emails" in a mail to this guest; no mail but a code goes out after it. */
    emailsStoppedAt: timestamp("emails_stopped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("guest_identities_id_uuid_check", table.id),
    unique("guest_identities_ws_id_key").on(table.workspaceId, table.id),
    unique("guest_identities_ws_link_id_key").on(table.workspaceId, table.shareLinkId, table.id),
    foreignKey({
      name: "guest_identities_ws_share_link_fk",
      columns: [table.workspaceId, table.shareLinkId],
      foreignColumns: [shareLinks.workspaceId, shareLinks.id],
    }).onDelete("cascade"),
    check("guest_identities_email_lower", sql`${table.email} = lower(${table.email})`),
    uniqueIndex("guest_identities_link_email_uidx").on(table.shareLinkId, table.email),
  ],
);

/**
 * One guest in one browser on one share link (D10). The cookie holds the raw
 * token; `verified_at` and the code belong to this session, never to the
 * identity, because anyone can type someone else's address.
 */
export const guestSessions = pgTable(
  "guest_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    shareLinkId: text("share_link_id").notNull(),
    guestIdentityId: text("guest_identity_id").notNull(),
    /** The name typed in this session. The identity's name belongs to whoever used the address first. */
    displayName: text("display_name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    otpHash: text("otp_hash"),
    otpExpiresAt: timestamp("otp_expires_at", { withTimezone: true }),
    otpAttempts: integer("otp_attempts").notNull().default(0),
    otpLastSentAt: timestamp("otp_last_sent_at", { withTimezone: true }),
    otpSends: integer("otp_sends").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("guest_sessions_id_uuid_check", table.id),
    unique("guest_sessions_ws_link_id_key").on(table.workspaceId, table.shareLinkId, table.id),
    foreignKey({
      name: "guest_sessions_ws_share_link_fk",
      columns: [table.workspaceId, table.shareLinkId],
      foreignColumns: [shareLinks.workspaceId, shareLinks.id],
    }).onDelete("cascade"),
    // Of this link, not only of this workspace.
    foreignKey({
      name: "guest_sessions_ws_link_identity_fk",
      columns: [table.workspaceId, table.shareLinkId, table.guestIdentityId],
      foreignColumns: [guestIdentities.workspaceId, guestIdentities.shareLinkId, guestIdentities.id],
    }).onDelete("cascade"),
    check("guest_sessions_display_name_length_check", sql`char_length(${table.displayName}) BETWEEN 1 AND 100`),
    check("guest_sessions_otp_attempts_check", sql`${table.otpAttempts} BETWEEN 0 AND 5`),
    check("guest_sessions_otp_sends_check", sql`${table.otpSends} >= 0`),
    check("guest_sessions_otp_pair_check", sql`(${table.otpHash} IS NULL) = (${table.otpExpiresAt} IS NULL)`),
    check("guest_sessions_expiry_check", sql`${table.expiresAt} <= ${table.createdAt} + interval '7 days'`),
    // The registry's guests with their names, and the cascade from an identity.
    index("guest_sessions_link_identity_idx").on(table.workspaceId, table.shareLinkId, table.guestIdentityId),
    index("guest_sessions_link_active_idx")
      .on(table.workspaceId, table.shareLinkId)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

/**
 * Tree B: folders of raw footage inside one project (FOLDERS-V2 §7.1), built
 * like `project_containers` with the project as the root.
 */
export const rawFolders = pgTable(
  "raw_folders",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    parentId: text("parent_id"),
    depth: smallint("depth").notNull(),
    parentDepth: smallint("parent_depth").notNull().generatedAlwaysAs(sql`depth - 1`),
    name: text("name").notNull(),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    ...treeDeletionColumns(),
    /** Shared by everything that one delete took, so that restore brings back all of it. */
    deletionId: text("deletion_id"),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("raw_folders_id_uuid_check", table.id),
    check("raw_folders_depth_check", sql`${table.depth} BETWEEN 1 AND 8`),
    check("raw_folders_top_check", sql`(${table.parentId} IS NULL) = (${table.depth} = 1)`),
    check("raw_folders_name_check", sql`char_length(btrim(${table.name})) BETWEEN 1 AND 120`),
    check("raw_folders_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
    unique("raw_folders_ws_project_id_key").on(table.workspaceId, table.projectId, table.id),
    unique("raw_folders_ws_project_id_depth_key").on(table.workspaceId, table.projectId, table.id, table.depth),
    foreignKey({
      name: "raw_folders_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "raw_folders_parent_fk",
      columns: [table.workspaceId, table.projectId, table.parentId, table.parentDepth],
      foreignColumns: [table.workspaceId, table.projectId, table.id, table.depth],
    }),
    index("raw_folders_purge_idx")
      .on(table.workspaceId, table.purgeAfter)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    uniqueIndex("raw_folders_live_name_uidx")
      .on(table.workspaceId, table.projectId, sql`coalesce(${table.parentId}, '')`, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

/** Non-reviewable files (raw footage, references, music, docs) beside deliverables. */
export const projectFiles = pgTable(
  "project_files",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    /** Composite FK ON DELETE SET NULL (task_id), raw SQL. */
    taskId: text("task_id"),
    /** Null is the raw root of the project. */
    rawFolderId: text("raw_folder_id"),
    name: text("name").notNull(),
    kind: text("kind").$type<ProjectFileKind>().notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    objectKey: text("object_key").notNull(),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => users.id),
    ...treeDeletionColumns(),
    deletionId: text("deletion_id"),
    ...versionColumns(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("project_files_id_uuid_check", table.id),
    unique("project_files_ws_id_key").on(table.workspaceId, table.id),
    unique("project_files_ws_project_id_key").on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: "project_files_ws_raw_folder_fk",
      columns: [table.workspaceId, table.projectId, table.rawFolderId],
      foreignColumns: [rawFolders.workspaceId, rawFolders.projectId, rawFolders.id],
    }),
    check("project_files_deleted_check", sql`(${table.deletedAt} IS NULL) = (${table.purgeAfter} IS NULL)`),
    foreignKey({
      name: "project_files_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    check("project_files_kind_check", sql`${table.kind} IN (${oneOf(PROJECT_FILE_KINDS)})`),
    index("project_files_ws_project_idx").on(table.workspaceId, table.projectId, table.createdAt),
    index("project_files_purge_idx")
      .on(table.workspaceId, table.purgeAfter)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    index("project_files_live_folder_idx")
      .on(table.workspaceId, table.projectId, table.rawFolderId, table.createdAt)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

/**
 * Who a raw folder or file belongs to (FOLDERS-V2 §7.3): exactly one of the two
 * targets, in the row's own project. Not access to a project: the person must
 * already have that.
 */
export const rawAssignments = pgTable(
  "raw_assignments",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    rawFolderId: text("raw_folder_id"),
    projectFileId: text("project_file_id"),
    memberId: text("member_id").notNull(),
    assignedById: text("assigned_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("raw_assignments_id_uuid_check", table.id),
    check("raw_assignments_target_check", sql`num_nonnulls(${table.rawFolderId}, ${table.projectFileId}) = 1`),
    foreignKey({
      name: "raw_assignments_ws_folder_fk",
      columns: [table.workspaceId, table.projectId, table.rawFolderId],
      foreignColumns: [rawFolders.workspaceId, rawFolders.projectId, rawFolders.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "raw_assignments_ws_file_fk",
      columns: [table.workspaceId, table.projectId, table.projectFileId],
      foreignColumns: [projectFiles.workspaceId, projectFiles.projectId, projectFiles.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "raw_assignments_ws_member_fk",
      columns: [table.workspaceId, table.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }).onDelete("cascade"),
    uniqueIndex("raw_assignments_folder_member_uidx")
      .on(table.workspaceId, table.rawFolderId, table.memberId)
      .where(sql`${table.rawFolderId} IS NOT NULL`),
    uniqueIndex("raw_assignments_file_member_uidx")
      .on(table.workspaceId, table.projectFileId, table.memberId)
      .where(sql`${table.projectFileId} IS NOT NULL`),
    index("raw_assignments_member_idx").on(table.workspaceId, table.projectId, table.memberId),
  ],
);

/**
 * The poster and light 720p copy of a project file (FOLDERS-V2 §7.4), made by
 * the worker under a lease. Its bytes are shown, never billed.
 */
export const projectFileMedia = pgTable(
  "project_file_media",
  {
    projectFileId: text("project_file_id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    status: text("status").$type<ProjectFileMediaStatus>().notNull().default("pending"),
    posterKey: text("poster_key"),
    proxyKey: text("proxy_key"),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    error: text("error"),
  },
  (table) => [
    foreignKey({
      name: "project_file_media_ws_file_fk",
      columns: [table.workspaceId, table.projectFileId],
      foreignColumns: [projectFiles.workspaceId, projectFiles.id],
    }).onDelete("cascade"),
    check("project_file_media_status_check", sql`${table.status} IN (${oneOf(PROJECT_FILE_MEDIA_STATUSES)})`),
  ],
);

/** Server-side resumable upload (§8 F2); one reservation per session. */
export const uploadSessions = pgTable(
  "upload_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    intent: text("intent").$type<UploadSessionIntent>().notNull(),
    targetDeliverableId: text("target_deliverable_id"),
    newDeliverableName: text("new_deliverable_name"),
    projectId: text("project_id").notNull(),
    objectKey: text("object_key").notNull(),
    /** Null until `POST /uploads/:id/started` (Uppy creates the multipart upload itself). */
    s3UploadId: text("s3_upload_id"),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    reservationId: text("reservation_id").notNull(),
    status: text("status").$type<UploadSessionStatus>().notNull().default("open"),
    resultVersionId: text("result_version_id"),
    resultProjectFileId: text("result_project_file_id"),
    /** Composite FK ON DELETE SET NULL (task_id), raw SQL. */
    taskId: text("task_id"),
    folderName: text("folder_name"),
    isClientVisible: boolean("is_client_visible").notNull().default(false),
    fileName: text("file_name").notNull(),
    /** Canonical, from the extension; the object is created with it and `HeadObject` must match. */
    contentType: text("content_type").notNull(),
    partSizeBytes: integer("part_size_bytes").notNull(),
    /** Stored, never trusted. */
    partialHash: text("partial_hash"),
    projectFileKind: text("project_file_kind").$type<ProjectFileKind>(),
    /**
     * No key: the folder is judged when the upload completes, and may be gone by then.
     * Cleared once the file is in it; on a completed session it is the folder the file missed.
     */
    rawFolderId: text("raw_folder_id"),
    failureCode: text("failure_code"),
    storageCleanedAt: timestamp("storage_cleaned_at", { withTimezone: true }),
    /** A8 janitor counters: a cleanup that keeps failing backs off, then stops with an alert. */
    cleanupAttempts: integer("cleanup_attempts").notNull().default(0),
    cleanupNextAttemptAt: timestamp("cleanup_next_attempt_at", { withTimezone: true }),
    cleanupDeadAt: timestamp("cleanup_dead_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("upload_sessions_id_uuid_check", table.id),
    unique("upload_sessions_reservation_key").on(table.reservationId),
    foreignKey({
      name: "upload_sessions_ws_project_fk",
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "upload_sessions_ws_target_deliverable_fk",
      columns: [table.workspaceId, table.targetDeliverableId],
      foreignColumns: [deliverables.workspaceId, deliverables.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "upload_sessions_ws_reservation_fk",
      columns: [table.workspaceId, table.reservationId],
      foreignColumns: [uploadReservations.workspaceId, uploadReservations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "upload_sessions_ws_result_version_fk",
      columns: [table.workspaceId, table.resultVersionId],
      foreignColumns: [versions.workspaceId, versions.id],
    }).onDelete("cascade"),
    check(
      "upload_sessions_intent_check",
      sql`${table.intent} IN (${oneOf(UPLOAD_SESSION_INTENTS)})`,
    ),
    check(
      "upload_sessions_status_check",
      sql`${table.status} IN (${oneOf(UPLOAD_SESSION_STATUSES)})`,
    ),
    foreignKey({
      name: "upload_sessions_ws_result_file_fk",
      columns: [table.workspaceId, table.resultProjectFileId],
      foreignColumns: [projectFiles.workspaceId, projectFiles.id],
    }).onDelete("cascade"),
    index("upload_sessions_ws_status_expires_idx").on(
      table.workspaceId,
      table.status,
      table.expiresAt,
    ),
  ],
);

/** Replay store for `Idempotency-Key` (§6.7). */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Member, client or guest identity id: no single parent table. */
    actorId: text("actor_id").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    status: text("status").$type<IdempotencyKeyStatus>().notNull().default("in_progress"),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uuidCheck("idempotency_keys_key_uuid_check", table.key),
    check(
      "idempotency_keys_status_check",
      sql`${table.status} IN (${oneOf(IDEMPOTENCY_KEY_STATUSES)})`,
    ),
    uniqueIndex("idem_unique").on(table.workspaceId, table.actorId, table.key),
  ],
);

/**
 * How one person likes to see one list: choices only, never an id of a project
 * or folder, so it cannot keep a name for someone who lost access (HUB-PLAN §2.1).
 */
export const userViewPreferences = pgTable(
  "user_view_preferences",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").$type<StoredViewPreferenceScope>().notNull(),
    prefs: jsonb("prefs").$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId, table.scope] }),
    check("user_view_preferences_scope_check", sql`${table.scope} IN (${oneOf(STORED_VIEW_PREFERENCE_SCOPES)})`),
    check(
      "user_view_preferences_prefs_check",
      sql`jsonb_typeof(${table.prefs}) = 'object' AND pg_column_size(${table.prefs}) <= ${sql.raw(String(VIEW_PREFERENCE_BYTES))}`,
    ),
  ],
);

/** Who a message names. The row is why they are told; it gives no access to anything. */
export const messageMentions = pgTable(
  "message_mentions",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.userId] }),
    foreignKey({
      name: "message_mentions_ws_message_fk",
      columns: [table.workspaceId, table.messageId],
      foreignColumns: [messages.workspaceId, messages.id],
    }).onDelete("cascade"),
    index("message_mentions_ws_user_created_idx").on(table.workspaceId, table.userId, table.createdAt),
  ],
);

/** What a message points at: ids only, never a title, status or URL. Who may see a target is judged on each read. */
export const messageReferences = pgTable(
  "message_references",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    kind: text("kind").$type<MessageReferenceKind>().notNull(),
    taskId: text("task_id"),
    commentId: text("comment_id"),
    projectFileId: text("project_file_id"),
    deliverableId: text("deliverable_id"),
    versionId: text("version_id"),
    scriptId: text("script_id"),
    scriptBlockId: text("script_block_id"),
    storyboardId: text("storyboard_id"),
    storyboardFrameId: text("storyboard_frame_id"),
    frame: integer("frame"),
  },
  (table) => [
    primaryKey({ columns: [table.messageId, table.ordinal] }),
    foreignKey({ name: "message_references_ws_message_fk", columns: [table.workspaceId, table.messageId], foreignColumns: [messages.workspaceId, messages.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_task_fk", columns: [table.workspaceId, table.taskId], foreignColumns: [tasks.workspaceId, tasks.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_comment_fk", columns: [table.workspaceId, table.commentId], foreignColumns: [comments.workspaceId, comments.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_file_fk", columns: [table.workspaceId, table.projectFileId], foreignColumns: [projectFiles.workspaceId, projectFiles.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_deliverable_fk", columns: [table.workspaceId, table.deliverableId], foreignColumns: [deliverables.workspaceId, deliverables.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_version_fk", columns: [table.workspaceId, table.versionId], foreignColumns: [versions.workspaceId, versions.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_script_fk", columns: [table.workspaceId, table.scriptId], foreignColumns: [scripts.workspaceId, scripts.id] }).onDelete("cascade"),
    foreignKey({ name: "message_references_ws_frame_fk", columns: [table.workspaceId, table.storyboardId, table.storyboardFrameId], foreignColumns: [storyboardFrames.workspaceId, storyboardFrames.storyboardId, storyboardFrames.id] }).onDelete("cascade"),
    check("message_references_ordinal_check", sql`${table.ordinal} BETWEEN 0 AND ${sql.raw(String(MESSAGE_REFERENCES_LIMIT - 1))}`),
    // Exactly the columns of the kind are set.
    check(
      "message_references_kind_check",
      sql`CASE ${table.kind}
        WHEN 'task' THEN ${table.taskId} IS NOT NULL AND num_nonnulls(${table.commentId}, ${table.projectFileId}, ${table.deliverableId}, ${table.versionId}, ${table.scriptId}, ${table.scriptBlockId}, ${table.storyboardId}, ${table.storyboardFrameId}, ${table.frame}) = 0
        WHEN 'comment' THEN ${table.commentId} IS NOT NULL AND num_nonnulls(${table.taskId}, ${table.projectFileId}, ${table.deliverableId}, ${table.versionId}, ${table.scriptId}, ${table.scriptBlockId}, ${table.storyboardId}, ${table.storyboardFrameId}, ${table.frame}) = 0
        WHEN 'project_file' THEN ${table.projectFileId} IS NOT NULL AND num_nonnulls(${table.taskId}, ${table.commentId}, ${table.deliverableId}, ${table.versionId}, ${table.scriptId}, ${table.scriptBlockId}, ${table.storyboardId}, ${table.storyboardFrameId}, ${table.frame}) = 0
        WHEN 'deliverable' THEN ${table.deliverableId} IS NOT NULL AND (${table.frame} IS NULL OR (${table.versionId} IS NOT NULL AND ${table.frame} >= 0)) AND num_nonnulls(${table.taskId}, ${table.commentId}, ${table.projectFileId}, ${table.scriptId}, ${table.scriptBlockId}, ${table.storyboardId}, ${table.storyboardFrameId}) = 0
        WHEN 'script' THEN ${table.scriptId} IS NOT NULL AND (${table.scriptBlockId} IS NULL OR char_length(${table.scriptBlockId}) BETWEEN 1 AND ${sql.raw(String(SCRIPT_BLOCK_ID_LENGTH))}) AND num_nonnulls(${table.taskId}, ${table.commentId}, ${table.projectFileId}, ${table.deliverableId}, ${table.versionId}, ${table.storyboardId}, ${table.storyboardFrameId}, ${table.frame}) = 0
        WHEN 'storyboard_frame' THEN num_nonnulls(${table.storyboardId}, ${table.storyboardFrameId}) = 2 AND num_nonnulls(${table.taskId}, ${table.commentId}, ${table.projectFileId}, ${table.deliverableId}, ${table.versionId}, ${table.scriptId}, ${table.scriptBlockId}, ${table.frame}) = 0
        ELSE false END`,
    ),
  ],
);
