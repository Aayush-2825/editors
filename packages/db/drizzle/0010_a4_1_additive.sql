-- A4.1 (ARCHITECTURE §7.1, §7.2, §7.2b, D6, D10, D18): review requests, reviewers,
-- decisions, guest identities, project files, upload sessions and idempotency keys,
-- plus nullable or defaulted columns on existing tables. Additive only: no renames,
-- type changes or drops. Parents are still video_assets / video_versions; A4.2
-- renames them and these constraints follow.
--
-- tables.ts now mirrors the 0008 composite keys, so drizzle-kit re-emitted them here;
-- those statements were removed (they already exist) and only the snapshot keeps them.
CREATE TABLE "guest_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"share_link_id" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"verified_at" timestamp with time zone,
	"otp_hash" text,
	"otp_expires_at" timestamp with time zone,
	"otp_attempts" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_identities_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "guest_identities_id_uuid_check" CHECK ("guest_identities"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "guest_identities_email_lower" CHECK ("guest_identities"."email" = lower("guest_identities"."email"))
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"workspace_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_key_uuid_check" CHECK ("idempotency_keys"."key" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "idempotency_keys_status_check" CHECK ("idempotency_keys"."status" IN ('in_progress', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "project_files" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"object_key" text NOT NULL,
	"uploaded_by" text NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_files_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "project_files_id_uuid_check" CHECK ("project_files"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "project_files_kind_check" CHECK ("project_files"."kind" IN ('raw', 'reference', 'music', 'doc', 'other'))
);
--> statement-breakpoint
CREATE TABLE "review_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"request_id" text NOT NULL,
	"reviewer_id" text NOT NULL,
	"decision" text NOT NULL,
	"reason" text,
	"decided_by_kind" text NOT NULL,
	"decided_by_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_decisions_id_uuid_check" CHECK ("review_decisions"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "rd_decision_check" CHECK ("review_decisions"."decision" IN ('approve', 'request_changes')),
	CONSTRAINT "rd_decided_by_kind_check" CHECK ("review_decisions"."decided_by_kind" IN ('member', 'client', 'guest'))
);
--> statement-breakpoint
CREATE TABLE "review_request_reviewers" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"request_id" text NOT NULL,
	"user_id" text,
	"guest_email" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rrr_ws_req_id" UNIQUE("workspace_id","request_id","id"),
	CONSTRAINT "review_request_reviewers_id_uuid_check" CHECK ("review_request_reviewers"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "rrr_state_check" CHECK ("review_request_reviewers"."state" IN ('pending', 'approved', 'changes_requested', 'ineligible')),
	CONSTRAINT "rrr_one_identity" CHECK (("review_request_reviewers"."user_id" IS NULL) <> ("review_request_reviewers"."guest_email" IS NULL)),
	CONSTRAINT "rrr_guest_email_lower" CHECK ("review_request_reviewers"."guest_email" = lower("review_request_reviewers"."guest_email"))
);
--> statement-breakpoint
CREATE TABLE "review_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"deliverable_id" text NOT NULL,
	"version_id" text NOT NULL,
	"stage" text NOT NULL,
	"rule" text DEFAULT 'any' NOT NULL,
	"is_final" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"status_before" text NOT NULL,
	"requested_by" text NOT NULL,
	"message" text,
	"due_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rr_ws_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "review_requests_id_uuid_check" CHECK ("review_requests"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "review_requests_stage_check" CHECK ("review_requests"."stage" IN ('internal', 'client')),
	CONSTRAINT "review_requests_rule_check" CHECK ("review_requests"."rule" IN ('any', 'all')),
	CONSTRAINT "review_requests_status_check" CHECK ("review_requests"."status" IN ('open', 'approved', 'changes_requested', 'cancelled', 'superseded', 'expired')),
	CONSTRAINT "review_requests_status_before_check" CHECK ("review_requests"."status_before" IN ('draft', 'internal_approved'))
);
--> statement-breakpoint
CREATE TABLE "upload_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"intent" text NOT NULL,
	"target_deliverable_id" text,
	"new_deliverable_name" text,
	"project_id" text NOT NULL,
	"object_key" text NOT NULL,
	"s3_upload_id" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"reservation_id" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"result_version_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_sessions_reservation_key" UNIQUE("reservation_id"),
	CONSTRAINT "upload_sessions_id_uuid_check" CHECK ("upload_sessions"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "upload_sessions_intent_check" CHECK ("upload_sessions"."intent" IN ('new_version', 'new_deliverable', 'project_file')),
	CONSTRAINT "upload_sessions_status_check" CHECK ("upload_sessions"."status" IN ('open', 'completing', 'completed', 'aborted'))
);
--> statement-breakpoint
ALTER TABLE "share_links" ALTER COLUMN "can_approve" SET DEFAULT false;
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD COLUMN "deliverable_id" text;
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD COLUMN "review_request_id" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "actor" jsonb;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "project_id" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "target_type" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "target_id" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "target_url" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "action" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "group_key" text;
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "archived_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "label" text;
--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "last_opened_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "payable_editor_id" text;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "current_version_id" text;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "status" text DEFAULT 'draft' NOT NULL;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "is_archived" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD COLUMN "delivered_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD COLUMN "guest_identity_id" text;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD COLUMN "frame" integer;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD COLUMN "frame_end" integer;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD COLUMN "deleted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "fps_num" integer;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "fps_den" integer;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "duration_frames" integer;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "pts_offset_ms" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "content_sha256_partial" text;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "processing_status" text DEFAULT 'uploading' NOT NULL;
--> statement-breakpoint
ALTER TABLE "video_versions" ADD COLUMN "review_status" text DEFAULT 'draft' NOT NULL;
--> statement-breakpoint
ALTER TABLE "workspace_members" ADD COLUMN "permission_epoch" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_ws_id_key" UNIQUE("workspace_id","id");
--> statement-breakpoint
ALTER TABLE "upload_reservations" ADD CONSTRAINT "upload_reservations_ws_id_key" UNIQUE("workspace_id","id");
--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "deliverables_ws_proj_id" UNIQUE("workspace_id","project_id","id");
--> statement-breakpoint
ALTER TABLE "video_versions" ADD CONSTRAINT "versions_ws_deliv_id" UNIQUE("workspace_id","asset_id","id");
--> statement-breakpoint
ALTER TABLE "guest_identities" ADD CONSTRAINT "guest_identities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "guest_identities" ADD CONSTRAINT "guest_identities_ws_share_link_fk" FOREIGN KEY ("workspace_id","share_link_id") REFERENCES "public"."share_links"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_ws_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "review_decisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "rd_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."review_requests"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "rd_reviewer_fk" FOREIGN KEY ("workspace_id","request_id","reviewer_id") REFERENCES "public"."review_request_reviewers"("workspace_id","request_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_request_reviewers" ADD CONSTRAINT "review_request_reviewers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_request_reviewers" ADD CONSTRAINT "review_request_reviewers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_request_reviewers" ADD CONSTRAINT "rrr_ws_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."review_requests"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "review_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_version_consistent" FOREIGN KEY ("workspace_id","deliverable_id","version_id") REFERENCES "public"."video_versions"("workspace_id","asset_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_deliverable_project_consistent" FOREIGN KEY ("workspace_id","project_id","deliverable_id") REFERENCES "public"."video_assets"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_ws_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_ws_target_deliverable_fk" FOREIGN KEY ("workspace_id","target_deliverable_id") REFERENCES "public"."video_assets"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_ws_reservation_fk" FOREIGN KEY ("workspace_id","reservation_id") REFERENCES "public"."upload_reservations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_ws_result_version_fk" FOREIGN KEY ("workspace_id","result_version_id") REFERENCES "public"."video_versions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "guest_identities_link_email_uidx" ON "guest_identities" USING btree ("share_link_id","email");
--> statement-breakpoint
CREATE UNIQUE INDEX "idem_unique" ON "idempotency_keys" USING btree ("workspace_id","actor_id","key");
--> statement-breakpoint
CREATE INDEX "project_files_ws_project_idx" ON "project_files" USING btree ("workspace_id","project_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "rd_once" ON "review_decisions" USING btree ("request_id","reviewer_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "rrr_user" ON "review_request_reviewers" USING btree ("request_id","user_id") WHERE "review_request_reviewers"."user_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "rrr_guest" ON "review_request_reviewers" USING btree ("request_id","guest_email") WHERE "review_request_reviewers"."guest_email" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "rr_one_open_per_version" ON "review_requests" USING btree ("version_id") WHERE "review_requests"."status" = 'open';
--> statement-breakpoint
CREATE INDEX "rr_project_status" ON "review_requests" USING btree ("workspace_id","project_id","status");
--> statement-breakpoint
CREATE INDEX "upload_sessions_ws_status_expires_idx" ON "upload_sessions" USING btree ("workspace_id","status","expires_at");
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_review_request_fk" FOREIGN KEY ("workspace_id","review_request_id") REFERENCES "public"."review_requests"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ws_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "video_assets_payable_editor_id_users_id_fk" FOREIGN KEY ("payable_editor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD CONSTRAINT "comments_ws_guest_identity_fk" FOREIGN KEY ("workspace_id","guest_identity_id") REFERENCES "public"."guest_identities"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_status_check" CHECK ("share_links"."status" IN ('active', 'revoked'));
--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "deliverables_status_check" CHECK ("video_assets"."status" IN ('draft', 'in_review', 'changes_requested', 'internal_approved', 'approved', 'superseded'));
--> statement-breakpoint
ALTER TABLE "video_versions" ADD CONSTRAINT "versions_processing_status_check" CHECK ("video_versions"."processing_status" IN ('uploading', 'processing', 'ready', 'failed', 'trashed'));
--> statement-breakpoint
ALTER TABLE "video_versions" ADD CONSTRAINT "versions_review_status_check" CHECK ("video_versions"."review_status" IN ('draft', 'in_review', 'changes_requested', 'internal_approved', 'approved', 'superseded'));
--> statement-breakpoint
-- Raw SQL Drizzle cannot express (DEFERRABLE, SET NULL (col)).
-- The current version must belong to this deliverable (§7.2b); deferred so a
-- deliverable and its first version can be inserted in one transaction.
ALTER TABLE "video_assets" ADD CONSTRAINT "deliverables_current_version_fk" FOREIGN KEY ("workspace_id", "id", "current_version_id") REFERENCES "video_versions" ("workspace_id", "asset_id", "id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_deliverable_fk" FOREIGN KEY ("workspace_id", "deliverable_id") REFERENCES "video_assets" ("workspace_id", "id") ON DELETE SET NULL ("deliverable_id");
--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_ws_task_fk" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "tasks" ("workspace_id", "id") ON DELETE SET NULL ("task_id");
