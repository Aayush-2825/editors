CREATE TABLE "user_view_preferences" (
	"workspace_id" text NOT NULL,
	"user_id" text NOT NULL,
	"scope" text NOT NULL,
	"prefs" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_view_preferences_workspace_id_user_id_scope_pk" PRIMARY KEY("workspace_id","user_id","scope"),
	CONSTRAINT "user_view_preferences_scope_check" CHECK ("user_view_preferences"."scope" IN ('clients', 'containers', 'edited', 'raw', 'tasks', 'shares', 'tree')),
	CONSTRAINT "user_view_preferences_prefs_check" CHECK (jsonb_typeof("user_view_preferences"."prefs") = 'object' AND pg_column_size("user_view_preferences"."prefs") <= 4096)
);
--> statement-breakpoint
ALTER TABLE "deliverables" ADD COLUMN "deleted_by_id" text;--> statement-breakpoint
ALTER TABLE "deliverables" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "deleted_by_id" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "upload_session_id" text;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "deleted_by_id" text;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "purge_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "time_zone" text DEFAULT 'UTC' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_view_preferences" ADD CONSTRAINT "user_view_preferences_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_view_preferences" ADD CONSTRAINT "user_view_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliverables" ADD CONSTRAINT "deliverables_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "versions" ADD CONSTRAINT "versions_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deliverables_purge_idx" ON "deliverables" USING btree ("workspace_id","purge_after") WHERE "deliverables"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "deliverables_delivered_idx" ON "deliverables" USING btree ("workspace_id","delivered_at") WHERE "deliverables"."delivered_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "project_containers_purge_idx" ON "project_containers" USING btree ("workspace_id","purge_after") WHERE "project_containers"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "project_files_purge_idx" ON "project_files" USING btree ("workspace_id","purge_after") WHERE "project_files"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "projects_purge_idx" ON "projects" USING btree ("workspace_id","purge_after") WHERE "projects"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "raw_folders_purge_idx" ON "raw_folders" USING btree ("workspace_id","purge_after") WHERE "raw_folders"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "versions_purge_idx" ON "versions" USING btree ("workspace_id","purge_after") WHERE "versions"."deleted_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_ws_upload_session_key" UNIQUE("workspace_id","upload_session_id");--> statement-breakpoint
ALTER TABLE "deliverables" ADD CONSTRAINT "deliverables_deleted_check" CHECK (("deliverables"."deleted_at" IS NULL) = ("deliverables"."purge_after" IS NULL));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_deleted_check" CHECK (("projects"."deleted_at" IS NULL) = ("projects"."purge_after" IS NULL));--> statement-breakpoint
ALTER TABLE "versions" ADD CONSTRAINT "versions_deleted_check" CHECK (("versions"."deleted_at" IS NULL) = ("versions"."purge_after" IS NULL));--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_time_zone_check" CHECK (char_length("workspaces"."time_zone") BETWEEN 1 AND 64);