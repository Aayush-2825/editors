CREATE TABLE "script_block_tasks" (
	"workspace_id" text NOT NULL,
	"script_id" text NOT NULL,
	"block_id" text NOT NULL,
	"task_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "script_block_tasks_script_id_block_id_task_id_pk" PRIMARY KEY("script_id","block_id","task_id"),
	CONSTRAINT "script_block_tasks_block_check" CHECK (char_length("script_block_tasks"."block_id") BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE "script_members" (
	"workspace_id" text NOT NULL,
	"script_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "script_members_workspace_id_script_id_user_id_pk" PRIMARY KEY("workspace_id","script_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "script_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"content" jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_by_id" text,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "script_templates_id_uuid_check" CHECK ("script_templates"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "script_templates_name_check" CHECK (char_length(btrim("script_templates"."name")) BETWEEN 1 AND 120),
	CONSTRAINT "script_templates_description_check" CHECK (char_length("script_templates"."description") <= 500),
	CONSTRAINT "script_templates_content_check" CHECK (jsonb_typeof("script_templates"."content") = 'array')
);
--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_subject_check";--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_client_subject_check";--> statement-breakpoint
ALTER TABLE "share_links" DROP CONSTRAINT "share_links_scope_type_check";--> statement-breakpoint
ALTER TABLE "share_links" DROP CONSTRAINT "share_links_scope_check";--> statement-breakpoint
DROP INDEX "script_versions_script_idx";--> statement-breakpoint
ALTER TABLE "review_requests" ALTER COLUMN "deliverable_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "review_requests" ALTER COLUMN "version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "script_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "script_version_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "script_block_id" text;--> statement-breakpoint
ALTER TABLE "review_requests" ADD COLUMN "subject_kind" text DEFAULT 'version' NOT NULL;--> statement-breakpoint
ALTER TABLE "review_requests" ADD COLUMN "script_id" text;--> statement-breakpoint
ALTER TABLE "review_requests" ADD COLUMN "script_version_id" text;--> statement-breakpoint
-- What each version was called was never kept, so an old one takes its script's name of today.
ALTER TABLE "script_versions" ADD COLUMN "title" text;--> statement-breakpoint
UPDATE "script_versions" v SET "title" = s."title" FROM "scripts" s WHERE s."id" = v."script_id";--> statement-breakpoint
ALTER TABLE "script_versions" ALTER COLUMN "title" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "script_versions" ADD COLUMN "content" jsonb;--> statement-breakpoint
ALTER TABLE "script_versions" ADD COLUMN "review_status" text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "script_versions" ADD COLUMN "is_client_visible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "script_versions" ADD COLUMN "client_download_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "script_versions" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "script_versions" ADD COLUMN "event_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "yjs_state_bin" "bytea";--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "production_status" text DEFAULT 'idea' NOT NULL;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "idea_position" text COLLATE "C";--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "target_platform" text;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "target_duration_seconds" integer;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "hook" text;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "scripts" ADD COLUMN "event_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "script_id" text;--> statement-breakpoint
-- Two saves at once could both take the next number. Those scripts are numbered again in the order
-- the versions were made; every other script keeps its numbers, and no version is removed.
UPDATE "script_versions" v SET "version_number" = n."number"
  FROM (SELECT "id", row_number() OVER (PARTITION BY "script_id" ORDER BY "created_at", "version_number", "id") AS "number"
    FROM "script_versions" WHERE "script_id" IN
      (SELECT "script_id" FROM "script_versions" GROUP BY "script_id", "version_number" HAVING count(*) > 1)) n
  WHERE n."id" = v."id" AND v."version_number" <> n."number";--> statement-breakpoint
-- The unique keys stand before the foreign keys that point at them; drizzle-kit put them after.
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_script_id_id_key" UNIQUE("workspace_id","script_id","id");--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_script_number_key" UNIQUE("script_id","version_number");--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_ws_script_id_key" UNIQUE("workspace_id","script_id","id");--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_ws_project_id_key" UNIQUE("workspace_id","project_id","id");--> statement-breakpoint
ALTER TABLE "script_block_tasks" ADD CONSTRAINT "script_block_tasks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_block_tasks" ADD CONSTRAINT "script_block_tasks_ws_script_fk" FOREIGN KEY ("workspace_id","script_id") REFERENCES "public"."scripts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_block_tasks" ADD CONSTRAINT "script_block_tasks_ws_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_members" ADD CONSTRAINT "script_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_members" ADD CONSTRAINT "script_members_ws_script_fk" FOREIGN KEY ("workspace_id","script_id") REFERENCES "public"."scripts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_members" ADD CONSTRAINT "script_members_ws_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_templates" ADD CONSTRAINT "script_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_templates" ADD CONSTRAINT "script_templates_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- The people named on a script become rows. Whoever is no member of the workspace is left out; the old list stays.
INSERT INTO "script_members" ("workspace_id", "script_id", "user_id")
  SELECT DISTINCT s."workspace_id", s."id", m."user_id" FROM "scripts" s
  CROSS JOIN LATERAL jsonb_array_elements_text(CASE jsonb_typeof(s."allowed_user_ids") WHEN 'array' THEN s."allowed_user_ids" ELSE '[]' END) AS named("user_id")
  JOIN "workspace_members" m ON m."workspace_id" = s."workspace_id" AND m."user_id" = named."user_id";--> statement-breakpoint
CREATE INDEX "script_block_tasks_task_idx" ON "script_block_tasks" USING btree ("workspace_id","task_id");--> statement-breakpoint
CREATE INDEX "script_members_user_idx" ON "script_members" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "script_templates_name_uidx" ON "script_templates" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_script_fk" FOREIGN KEY ("workspace_id","script_id") REFERENCES "public"."scripts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_script_version_fk" FOREIGN KEY ("workspace_id","script_id","script_version_id") REFERENCES "public"."script_versions"("workspace_id","script_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_script_parent_fk" FOREIGN KEY ("workspace_id","script_id","parent_id") REFERENCES "public"."comments"("workspace_id","script_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_script_version_consistent" FOREIGN KEY ("workspace_id","script_id","script_version_id") REFERENCES "public"."script_versions"("workspace_id","script_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_script_project_consistent" FOREIGN KEY ("workspace_id","project_id","script_id") REFERENCES "public"."scripts"("workspace_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_ws_script_fk" FOREIGN KEY ("workspace_id","script_id") REFERENCES "public"."scripts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_workspace_script_created_idx" ON "comments" USING btree ("workspace_id","script_id","created_at") WHERE "comments"."script_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rr_one_open_per_script_version" ON "review_requests" USING btree ("script_version_id") WHERE "review_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "rr_script_idx" ON "review_requests" USING btree ("workspace_id","script_id") WHERE "review_requests"."script_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "scripts_ws_updated_idx" ON "scripts" USING btree ("workspace_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "share_links_workspace_script_idx" ON "share_links" USING btree ("workspace_id","script_id") WHERE "share_links"."script_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_subject_check" CHECK (num_nonnulls("comments"."version_id", "comments"."task_id", "comments"."script_id") = 1
        AND ("comments"."version_id" IS NOT NULL OR num_nonnulls("comments"."frame", "comments"."frame_end") = 0)
        AND ("comments"."script_id" IS NOT NULL OR num_nonnulls("comments"."script_version_id", "comments"."script_block_id") = 0)
        AND ("comments"."script_block_id" IS NULL OR char_length("comments"."script_block_id") BETWEEN 1 AND 120));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_client_subject_check" CHECK ("comments"."audience" <> 'client' OR num_nonnulls("comments"."version_id", "comments"."script_version_id") = 1);--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_subject_check" CHECK (CASE "review_requests"."subject_kind"
        WHEN 'version' THEN num_nonnulls("review_requests"."deliverable_id", "review_requests"."version_id") = 2 AND num_nonnulls("review_requests"."script_id", "review_requests"."script_version_id") = 0
        WHEN 'script_version' THEN num_nonnulls("review_requests"."script_id", "review_requests"."script_version_id") = 2 AND num_nonnulls("review_requests"."deliverable_id", "review_requests"."version_id") = 0
        ELSE false END);--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_review_status_check" CHECK ("script_versions"."review_status" IN ('draft', 'in_review', 'changes_requested', 'internal_approved', 'approved', 'superseded'));--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_production_status_check" CHECK ("scripts"."production_status" IN ('idea', 'drafted', 'approved', 'shot', 'edited'));--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_target_platform_check" CHECK (char_length("scripts"."target_platform") <= 60);--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_hook_check" CHECK (char_length("scripts"."hook") <= 300);--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_target_duration_check" CHECK ("scripts"."target_duration_seconds" BETWEEN 1 AND 36000);--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_type_check" CHECK ("share_links"."scope_type" IN ('deliverable', 'folder', 'project', 'script'));--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_check" CHECK (CASE "share_links"."scope_type"
        WHEN 'deliverable' THEN "share_links"."deliverable_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."script_id" IS NULL
        WHEN 'folder' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NOT NULL AND "share_links"."deliverable_id" IS NULL AND "share_links"."script_id" IS NULL
        WHEN 'project' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."deliverable_id" IS NULL AND "share_links"."script_id" IS NULL
        WHEN 'script' THEN "share_links"."script_id" IS NOT NULL AND num_nonnulls("share_links"."deliverable_id", "share_links"."project_id", "share_links"."folder_name") = 0
        ELSE false END);