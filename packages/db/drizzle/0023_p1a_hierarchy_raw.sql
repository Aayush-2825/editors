CREATE TABLE "project_containers" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"client_id" text,
	"root_key" text GENERATED ALWAYS AS (coalesce(client_id, 'none')) STORED NOT NULL,
	"parent_id" text,
	"depth" smallint NOT NULL,
	"parent_depth" smallint GENERATED ALWAYS AS (depth - 1) STORED NOT NULL,
	"name" text NOT NULL,
	"created_by_id" text,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" text,
	"purge_after" timestamp with time zone,
	"deleted_from_id" text,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_containers_ws_root_id_key" UNIQUE("workspace_id","root_key","id"),
	CONSTRAINT "project_containers_ws_root_id_depth_key" UNIQUE("workspace_id","root_key","id","depth"),
	CONSTRAINT "project_containers_id_uuid_check" CHECK ("project_containers"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "project_containers_depth_check" CHECK ("project_containers"."depth" BETWEEN 1 AND 5),
	CONSTRAINT "project_containers_top_check" CHECK (("project_containers"."parent_id" IS NULL) = ("project_containers"."depth" = 1)),
	CONSTRAINT "project_containers_name_check" CHECK (char_length(btrim("project_containers"."name")) BETWEEN 1 AND 140),
	CONSTRAINT "project_containers_deleted_check" CHECK (("project_containers"."deleted_at" IS NULL) = ("project_containers"."purge_after" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "project_file_media" (
	"project_file_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"poster_key" text,
	"proxy_key" text,
	"width" integer,
	"height" integer,
	"duration_ms" integer,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_until" timestamp with time zone,
	"error" text,
	CONSTRAINT "project_file_media_status_check" CHECK ("project_file_media"."status" IN ('pending', 'processing', 'ready', 'failed', 'unsupported'))
);
--> statement-breakpoint
CREATE TABLE "raw_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"raw_folder_id" text,
	"project_file_id" text,
	"member_id" text NOT NULL,
	"assigned_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "raw_assignments_id_uuid_check" CHECK ("raw_assignments"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "raw_assignments_target_check" CHECK (num_nonnulls("raw_assignments"."raw_folder_id", "raw_assignments"."project_file_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "raw_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"parent_id" text,
	"depth" smallint NOT NULL,
	"parent_depth" smallint GENERATED ALWAYS AS (depth - 1) STORED NOT NULL,
	"name" text NOT NULL,
	"created_by_id" text,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" text,
	"purge_after" timestamp with time zone,
	"deleted_from_id" text,
	"deletion_id" text,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "raw_folders_ws_project_id_key" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "raw_folders_ws_project_id_depth_key" UNIQUE("workspace_id","project_id","id","depth"),
	CONSTRAINT "raw_folders_id_uuid_check" CHECK ("raw_folders"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "raw_folders_depth_check" CHECK ("raw_folders"."depth" BETWEEN 1 AND 8),
	CONSTRAINT "raw_folders_top_check" CHECK (("raw_folders"."parent_id" IS NULL) = ("raw_folders"."depth" = 1)),
	CONSTRAINT "raw_folders_name_check" CHECK (char_length(btrim("raw_folders"."name")) BETWEEN 1 AND 120),
	CONSTRAINT "raw_folders_deleted_check" CHECK (("raw_folders"."deleted_at" IS NULL) = ("raw_folders"."purge_after" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "raw_folder_id" text;--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "deleted_by_id" text;--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "deleted_from_id" text;--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "deletion_id" text;--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_files" ADD COLUMN "event_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "container_id" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "root_key" text GENERATED ALWAYS AS (coalesce(client_id, 'none')) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "raw_folder_id" text;--> statement-breakpoint
ALTER TABLE "project_containers" ADD CONSTRAINT "project_containers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_containers" ADD CONSTRAINT "project_containers_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_containers" ADD CONSTRAINT "project_containers_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_containers" ADD CONSTRAINT "project_containers_ws_client_fk" FOREIGN KEY ("workspace_id","client_id") REFERENCES "public"."clients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_containers" ADD CONSTRAINT "project_containers_parent_fk" FOREIGN KEY ("workspace_id","root_key","parent_id","parent_depth") REFERENCES "public"."project_containers"("workspace_id","root_key","id","depth") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_file_media" ADD CONSTRAINT "project_file_media_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_file_media" ADD CONSTRAINT "project_file_media_ws_file_fk" FOREIGN KEY ("workspace_id","project_file_id") REFERENCES "public"."project_files"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_assignments" ADD CONSTRAINT "raw_assignments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_assignments" ADD CONSTRAINT "raw_assignments_assigned_by_id_users_id_fk" FOREIGN KEY ("assigned_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_assignments" ADD CONSTRAINT "raw_assignments_ws_folder_fk" FOREIGN KEY ("workspace_id","project_id","raw_folder_id") REFERENCES "public"."raw_folders"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Moved up from where drizzle-kit put it: the next key points at it.
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_ws_project_id_key" UNIQUE("workspace_id","project_id","id");--> statement-breakpoint
ALTER TABLE "raw_assignments" ADD CONSTRAINT "raw_assignments_ws_file_fk" FOREIGN KEY ("workspace_id","project_id","project_file_id") REFERENCES "public"."project_files"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_assignments" ADD CONSTRAINT "raw_assignments_ws_member_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_folders" ADD CONSTRAINT "raw_folders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_folders" ADD CONSTRAINT "raw_folders_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_folders" ADD CONSTRAINT "raw_folders_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_folders" ADD CONSTRAINT "raw_folders_ws_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_folders" ADD CONSTRAINT "raw_folders_parent_fk" FOREIGN KEY ("workspace_id","project_id","parent_id","parent_depth") REFERENCES "public"."raw_folders"("workspace_id","project_id","id","depth") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_containers_live_name_uidx" ON "project_containers" USING btree ("workspace_id","root_key",coalesce("parent_id", ''),lower("name")) WHERE "project_containers"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "project_containers_live_parent_idx" ON "project_containers" USING btree ("workspace_id","root_key","parent_id") WHERE "project_containers"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "raw_assignments_folder_member_uidx" ON "raw_assignments" USING btree ("workspace_id","raw_folder_id","member_id") WHERE "raw_assignments"."raw_folder_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "raw_assignments_file_member_uidx" ON "raw_assignments" USING btree ("workspace_id","project_file_id","member_id") WHERE "raw_assignments"."project_file_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "raw_assignments_member_idx" ON "raw_assignments" USING btree ("workspace_id","project_id","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "raw_folders_live_name_uidx" ON "raw_folders" USING btree ("workspace_id","project_id",coalesce("parent_id", ''),lower("name")) WHERE "raw_folders"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_ws_raw_folder_fk" FOREIGN KEY ("workspace_id","project_id","raw_folder_id") REFERENCES "public"."raw_folders"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_container_fk" FOREIGN KEY ("workspace_id","root_key","container_id") REFERENCES "public"."project_containers"("workspace_id","root_key","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_files_live_folder_idx" ON "project_files" USING btree ("workspace_id","project_id","raw_folder_id","created_at") WHERE "project_files"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "projects_workspace_container_updated_idx" ON "projects" USING btree ("workspace_id","container_id","updated_at");--> statement-breakpoint
ALTER TABLE "project_files" ADD CONSTRAINT "project_files_deleted_check" CHECK (("project_files"."deleted_at" IS NULL) = ("project_files"."purge_after" IS NULL));--> statement-breakpoint
-- Runtime grants (§7.3), stated as in 0020 for a database migrated by another owner.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.project_containers, public.raw_folders,
      public.raw_assignments, public.project_file_media TO app_runtime;
  END IF;
END $$;
