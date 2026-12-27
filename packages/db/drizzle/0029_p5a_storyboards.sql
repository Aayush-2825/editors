CREATE TABLE "storyboard_exports" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"storyboard_id" text NOT NULL,
	"storyboard_version_id" text NOT NULL,
	"audience" text NOT NULL,
	"layout" smallint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"object_key" text,
	"requested_by_id" text,
	"share_link_id" text,
	"guest_session_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyboard_exports_id_uuid_check" CHECK ("storyboard_exports"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "storyboard_exports_guest_check" CHECK (num_nonnulls("storyboard_exports"."share_link_id", "storyboard_exports"."guest_session_id") IN (0, 2) AND ("storyboard_exports"."guest_session_id" IS NULL OR ("storyboard_exports"."requested_by_id" IS NULL AND "storyboard_exports"."audience" = 'client'))),
	CONSTRAINT "storyboard_exports_audience_check" CHECK ("storyboard_exports"."audience" IN ('internal', 'client')),
	CONSTRAINT "storyboard_exports_layout_check" CHECK ("storyboard_exports"."layout" IN (1, 4, 6)),
	CONSTRAINT "storyboard_exports_status_check" CHECK ("storyboard_exports"."status" IN ('pending', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "storyboard_frames" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"storyboard_id" text NOT NULL,
	"position" text COLLATE "C" NOT NULL,
	"shot_number" text DEFAULT '' NOT NULL,
	"caption" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"duration_ms" integer,
	"image_id" text,
	"script_id" text,
	"script_block_id" text,
	"task_id" text,
	"deliverable_id" text,
	"deleted_at" timestamp with time zone,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyboard_frames_ws_board_id_key" UNIQUE("workspace_id","storyboard_id","id"),
	CONSTRAINT "storyboard_frames_id_uuid_check" CHECK ("storyboard_frames"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "storyboard_frames_shot_number_check" CHECK (char_length("storyboard_frames"."shot_number") <= 20),
	CONSTRAINT "storyboard_frames_caption_check" CHECK (char_length("storyboard_frames"."caption") <= 2000),
	CONSTRAINT "storyboard_frames_notes_check" CHECK (char_length("storyboard_frames"."notes") <= 4000),
	CONSTRAINT "storyboard_frames_duration_check" CHECK ("storyboard_frames"."duration_ms" BETWEEN 0 AND 600000),
	CONSTRAINT "storyboard_frames_script_link_check" CHECK (("storyboard_frames"."script_id" IS NULL) = ("storyboard_frames"."script_block_id" IS NULL)
        AND ("storyboard_frames"."script_block_id" IS NULL OR char_length("storyboard_frames"."script_block_id") BETWEEN 1 AND 120))
);
--> statement-breakpoint
CREATE TABLE "storyboard_images" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"storyboard_id" text NOT NULL,
	"original_object_key" text NOT NULL,
	"display_object_key" text,
	"thumb_object_key" text,
	"status" text DEFAULT 'uploading' NOT NULL,
	"size_bytes" bigint NOT NULL,
	"width" integer,
	"height" integer,
	"uploaded_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyboard_images_ws_board_id_key" UNIQUE("workspace_id","storyboard_id","id"),
	CONSTRAINT "storyboard_images_id_uuid_check" CHECK ("storyboard_images"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "storyboard_images_status_check" CHECK ("storyboard_images"."status" IN ('uploading', 'ready', 'failed')),
	CONSTRAINT "storyboard_images_size_check" CHECK ("storyboard_images"."size_bytes" BETWEEN 1 AND 26214400)
);
--> statement-breakpoint
CREATE TABLE "storyboard_version_frames" (
	"workspace_id" text NOT NULL,
	"storyboard_id" text NOT NULL,
	"storyboard_version_id" text NOT NULL,
	"frame_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"shot_number" text NOT NULL,
	"caption" text NOT NULL,
	"duration_ms" integer,
	"image_id" text,
	"script_id" text,
	"script_block_id" text,
	"task_id" text,
	"deliverable_id" text,
	CONSTRAINT "storyboard_version_frames_storyboard_version_id_frame_id_pk" PRIMARY KEY("storyboard_version_id","frame_id"),
	CONSTRAINT "storyboard_version_frames_ordinal_key" UNIQUE("storyboard_version_id","ordinal")
);
--> statement-breakpoint
CREATE TABLE "storyboard_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"storyboard_id" text NOT NULL,
	"version_number" integer NOT NULL,
	"title" text NOT NULL,
	"aspect_ratio" text NOT NULL,
	"label" text NOT NULL,
	"review_status" text DEFAULT 'draft' NOT NULL,
	"is_client_visible" boolean DEFAULT false NOT NULL,
	"client_download_enabled" boolean DEFAULT false NOT NULL,
	"published_by_id" text NOT NULL,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyboard_versions_board_number_key" UNIQUE("storyboard_id","version_number"),
	CONSTRAINT "storyboard_versions_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "storyboard_versions_ws_board_id_key" UNIQUE("workspace_id","storyboard_id","id"),
	CONSTRAINT "storyboard_versions_id_uuid_check" CHECK ("storyboard_versions"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "storyboard_versions_label_check" CHECK (char_length(btrim("storyboard_versions"."label")) >= 1 AND char_length("storyboard_versions"."label") <= 200),
	CONSTRAINT "storyboard_versions_title_check" CHECK (char_length(btrim("storyboard_versions"."title")) BETWEEN 1 AND 200),
	CONSTRAINT "storyboard_versions_aspect_ratio_check" CHECK ("storyboard_versions"."aspect_ratio" IN ('16:9', '9:16', '1:1', '4:5')),
	CONSTRAINT "storyboard_versions_review_status_check" CHECK ("storyboard_versions"."review_status" IN ('draft', 'in_review', 'changes_requested', 'internal_approved', 'approved', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "storyboards" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"deliverable_id" text,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"current_version_id" text,
	"aspect_ratio" text DEFAULT '16:9' NOT NULL,
	"created_by_id" text,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyboards_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "storyboards_ws_project_id_key" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "storyboards_id_uuid_check" CHECK ("storyboards"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "storyboards_title_check" CHECK (char_length(btrim("storyboards"."title")) BETWEEN 1 AND 200),
	CONSTRAINT "storyboards_status_check" CHECK ("storyboards"."status" IN ('draft', 'in_review', 'changes_requested', 'internal_approved', 'approved', 'superseded')),
	CONSTRAINT "storyboards_aspect_ratio_check" CHECK ("storyboards"."aspect_ratio" IN ('16:9', '9:16', '1:1', '4:5'))
);
--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_subject_check";--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_client_subject_check";--> statement-breakpoint
ALTER TABLE "review_requests" DROP CONSTRAINT "rr_subject_check";--> statement-breakpoint
ALTER TABLE "share_links" DROP CONSTRAINT "share_links_scope_type_check";--> statement-breakpoint
ALTER TABLE "share_links" DROP CONSTRAINT "share_links_scope_check";--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "storyboard_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "storyboard_version_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "storyboard_frame_id" text;--> statement-breakpoint
ALTER TABLE "review_requests" ADD COLUMN "storyboard_id" text;--> statement-breakpoint
ALTER TABLE "review_requests" ADD COLUMN "storyboard_version_id" text;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "storyboard_id" text;--> statement-breakpoint
-- The unique keys stand before the foreign keys that point at them; drizzle-kit put them after.
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_storyboard_id_id_key" UNIQUE("workspace_id","storyboard_id","id");--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_ws_link_id_key" UNIQUE("workspace_id","share_link_id","id");--> statement-breakpoint
ALTER TABLE "storyboard_exports" ADD CONSTRAINT "storyboard_exports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_exports" ADD CONSTRAINT "storyboard_exports_requested_by_id_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_exports" ADD CONSTRAINT "storyboard_exports_ws_version_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_version_id") REFERENCES "public"."storyboard_versions"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_exports" ADD CONSTRAINT "storyboard_exports_ws_guest_session_fk" FOREIGN KEY ("workspace_id","share_link_id","guest_session_id") REFERENCES "public"."guest_sessions"("workspace_id","share_link_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_frames" ADD CONSTRAINT "storyboard_frames_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_frames" ADD CONSTRAINT "storyboard_frames_ws_board_fk" FOREIGN KEY ("workspace_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_frames" ADD CONSTRAINT "storyboard_frames_ws_image_fk" FOREIGN KEY ("workspace_id","storyboard_id","image_id") REFERENCES "public"."storyboard_images"("workspace_id","storyboard_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_images" ADD CONSTRAINT "storyboard_images_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_images" ADD CONSTRAINT "storyboard_images_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_images" ADD CONSTRAINT "storyboard_images_ws_board_fk" FOREIGN KEY ("workspace_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_version_frames" ADD CONSTRAINT "storyboard_version_frames_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_version_frames" ADD CONSTRAINT "storyboard_version_frames_ws_version_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_version_id") REFERENCES "public"."storyboard_versions"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_version_frames" ADD CONSTRAINT "storyboard_version_frames_ws_frame_fk" FOREIGN KEY ("workspace_id","storyboard_id","frame_id") REFERENCES "public"."storyboard_frames"("workspace_id","storyboard_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_version_frames" ADD CONSTRAINT "storyboard_version_frames_ws_image_fk" FOREIGN KEY ("workspace_id","storyboard_id","image_id") REFERENCES "public"."storyboard_images"("workspace_id","storyboard_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_versions" ADD CONSTRAINT "storyboard_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_versions" ADD CONSTRAINT "storyboard_versions_published_by_id_users_id_fk" FOREIGN KEY ("published_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboard_versions" ADD CONSTRAINT "storyboard_versions_ws_board_fk" FOREIGN KEY ("workspace_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_ws_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "storyboard_exports_expiry_idx" ON "storyboard_exports" USING btree ("workspace_id","expires_at");--> statement-breakpoint
CREATE INDEX "storyboard_frames_board_position_idx" ON "storyboard_frames" USING btree ("workspace_id","storyboard_id","position","id");--> statement-breakpoint
CREATE INDEX "storyboard_frames_task_idx" ON "storyboard_frames" USING btree ("workspace_id","task_id") WHERE "storyboard_frames"."task_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "storyboards_ws_project_updated_idx" ON "storyboards" USING btree ("workspace_id","project_id","updated_at","id");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_storyboard_fk" FOREIGN KEY ("workspace_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_storyboard_version_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_version_id") REFERENCES "public"."storyboard_versions"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_storyboard_frame_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_frame_id") REFERENCES "public"."storyboard_frames"("workspace_id","storyboard_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_storyboard_parent_fk" FOREIGN KEY ("workspace_id","storyboard_id","parent_id") REFERENCES "public"."comments"("workspace_id","storyboard_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_storyboard_version_consistent" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_version_id") REFERENCES "public"."storyboard_versions"("workspace_id","storyboard_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_storyboard_project_consistent" FOREIGN KEY ("workspace_id","project_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_ws_storyboard_fk" FOREIGN KEY ("workspace_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_workspace_storyboard_created_idx" ON "comments" USING btree ("workspace_id","storyboard_id","created_at") WHERE "comments"."storyboard_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rr_one_open_per_storyboard_version" ON "review_requests" USING btree ("storyboard_version_id") WHERE "review_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "rr_storyboard_idx" ON "review_requests" USING btree ("workspace_id","storyboard_id") WHERE "review_requests"."storyboard_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "share_links_workspace_storyboard_idx" ON "share_links" USING btree ("workspace_id","storyboard_id") WHERE "share_links"."storyboard_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_subject_check" CHECK (num_nonnulls("comments"."version_id", "comments"."task_id", "comments"."script_id", "comments"."storyboard_id") = 1
        AND ("comments"."version_id" IS NOT NULL OR num_nonnulls("comments"."frame", "comments"."frame_end") = 0)
        AND ("comments"."script_id" IS NOT NULL OR num_nonnulls("comments"."script_version_id", "comments"."script_block_id") = 0)
        AND ("comments"."storyboard_id" IS NOT NULL OR num_nonnulls("comments"."storyboard_version_id", "comments"."storyboard_frame_id") = 0)
        AND ("comments"."script_block_id" IS NULL OR char_length("comments"."script_block_id") BETWEEN 1 AND 120));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_client_subject_check" CHECK ("comments"."audience" <> 'client' OR num_nonnulls("comments"."version_id", "comments"."script_version_id", "comments"."storyboard_version_id") = 1);--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_subject_check" CHECK (CASE "review_requests"."subject_kind"
        WHEN 'version' THEN num_nonnulls("review_requests"."deliverable_id", "review_requests"."version_id") = 2 AND num_nonnulls("review_requests"."script_id", "review_requests"."script_version_id", "review_requests"."storyboard_id", "review_requests"."storyboard_version_id") = 0
        WHEN 'script_version' THEN num_nonnulls("review_requests"."script_id", "review_requests"."script_version_id") = 2 AND num_nonnulls("review_requests"."deliverable_id", "review_requests"."version_id", "review_requests"."storyboard_id", "review_requests"."storyboard_version_id") = 0
        WHEN 'storyboard_version' THEN num_nonnulls("review_requests"."storyboard_id", "review_requests"."storyboard_version_id") = 2 AND num_nonnulls("review_requests"."deliverable_id", "review_requests"."version_id", "review_requests"."script_id", "review_requests"."script_version_id") = 0
        ELSE false END);--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_type_check" CHECK ("share_links"."scope_type" IN ('deliverable', 'folder', 'project', 'script', 'storyboard'));--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_check" CHECK (CASE "share_links"."scope_type"
        WHEN 'deliverable' THEN "share_links"."deliverable_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."script_id" IS NULL AND "share_links"."storyboard_id" IS NULL
        WHEN 'folder' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NOT NULL AND "share_links"."deliverable_id" IS NULL AND "share_links"."script_id" IS NULL AND "share_links"."storyboard_id" IS NULL
        WHEN 'project' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."deliverable_id" IS NULL AND "share_links"."script_id" IS NULL AND "share_links"."storyboard_id" IS NULL
        WHEN 'script' THEN "share_links"."script_id" IS NOT NULL AND num_nonnulls("share_links"."deliverable_id", "share_links"."project_id", "share_links"."folder_name", "share_links"."storyboard_id") = 0
        WHEN 'storyboard' THEN "share_links"."storyboard_id" IS NOT NULL AND num_nonnulls("share_links"."deliverable_id", "share_links"."project_id", "share_links"."folder_name", "share_links"."script_id") = 0
        ELSE false END);--> statement-breakpoint
-- Raw SQL from here: what drizzle-kit cannot write. ON DELETE SET NULL (column) clears the link and keeps the row's workspace.
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_ws_deliverable_fk" FOREIGN KEY ("workspace_id","project_id","deliverable_id") REFERENCES "public"."deliverables"("workspace_id","project_id","id") ON DELETE SET NULL ("deliverable_id");--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_current_version_fk" FOREIGN KEY ("workspace_id","id","current_version_id") REFERENCES "public"."storyboard_versions"("workspace_id","storyboard_id","id") DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "storyboard_frames" ADD CONSTRAINT "storyboard_frames_ws_script_fk" FOREIGN KEY ("workspace_id","script_id") REFERENCES "public"."scripts"("workspace_id","id") ON DELETE SET NULL ("script_id");--> statement-breakpoint
-- The block id goes with its script: a key can only null its own columns, and a frame names both or neither.
CREATE FUNCTION storyboard_frames_unlink_block() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.script_block_id := NULL; RETURN NEW; END $$;--> statement-breakpoint
CREATE TRIGGER storyboard_frames_unlink_block BEFORE UPDATE OF "script_id" ON "storyboard_frames" FOR EACH ROW WHEN (NEW.script_id IS NULL) EXECUTE FUNCTION storyboard_frames_unlink_block();--> statement-breakpoint
ALTER TABLE "storyboard_frames" ADD CONSTRAINT "storyboard_frames_ws_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE SET NULL ("task_id");--> statement-breakpoint
ALTER TABLE "storyboard_frames" ADD CONSTRAINT "storyboard_frames_ws_deliverable_fk" FOREIGN KEY ("workspace_id","deliverable_id") REFERENCES "public"."deliverables"("workspace_id","id") ON DELETE SET NULL ("deliverable_id");--> statement-breakpoint
-- Checked at commit: deleting a project removes frames and images before the rows that still name them.
ALTER TABLE "storyboard_version_frames" ALTER CONSTRAINT "storyboard_version_frames_ws_frame_fk" DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "storyboard_version_frames" ALTER CONSTRAINT "storyboard_version_frames_ws_image_fk" DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "storyboard_frames" ALTER CONSTRAINT "storyboard_frames_ws_image_fk" DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
-- What was published is never rewritten. `pnpm db:roles` keeps this (`NEVER_UPDATED_TABLES`).
REVOKE UPDATE ON "storyboard_version_frames" FROM app_runtime;
