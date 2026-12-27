CREATE TABLE "canvas_edges" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	"from_item_id" text NOT NULL,
	"to_item_id" text NOT NULL,
	"label" text,
	"style" text DEFAULT 'arrow' NOT NULL,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_edges_id_uuid_check" CHECK ("canvas_edges"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "canvas_edges_ends_check" CHECK ("canvas_edges"."from_item_id" <> "canvas_edges"."to_item_id"),
	CONSTRAINT "canvas_edges_label_check" CHECK (char_length("canvas_edges"."label") <= 120),
	CONSTRAINT "canvas_edges_style_check" CHECK ("canvas_edges"."style" IN ('line', 'arrow'))
);
--> statement-breakpoint
CREATE TABLE "canvas_items" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	"kind" text NOT NULL,
	"x" double precision NOT NULL,
	"y" double precision NOT NULL,
	"width" double precision NOT NULL,
	"height" double precision NOT NULL,
	"stack_key" text COLLATE "C" NOT NULL,
	"deliverable_id" text,
	"version_id" text,
	"project_file_id" text,
	"task_id" text,
	"script_id" text,
	"script_block_id" text,
	"storyboard_id" text,
	"storyboard_frame_id" text,
	"comment_id" text,
	"note_text" text,
	"tone" text DEFAULT 'neutral' NOT NULL,
	"created_by_id" text,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_items_ws_canvas_id_key" UNIQUE("workspace_id","canvas_id","id"),
	CONSTRAINT "canvas_items_id_uuid_check" CHECK ("canvas_items"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "canvas_items_kind_check" CHECK (CASE "canvas_items"."kind"
    WHEN 'deliverable' THEN num_nonnulls("canvas_items"."deliverable_id") = 1 AND num_nonnulls("canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    WHEN 'project_file' THEN num_nonnulls("canvas_items"."project_file_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    WHEN 'storyboard_frame' THEN num_nonnulls("canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id") = 2 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    WHEN 'script' THEN num_nonnulls("canvas_items"."script_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    WHEN 'script_block' THEN num_nonnulls("canvas_items"."script_id", "canvas_items"."script_block_id") = 2 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    WHEN 'task' THEN num_nonnulls("canvas_items"."task_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    WHEN 'comment' THEN num_nonnulls("canvas_items"."comment_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."note_text") = 0
    WHEN 'note' THEN num_nonnulls("canvas_items"."note_text") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id") = 0
    ELSE false END),
	CONSTRAINT "canvas_items_place_check" CHECK (abs("canvas_items"."x") <= 1000000 AND abs("canvas_items"."y") <= 1000000),
	CONSTRAINT "canvas_items_size_check" CHECK ("canvas_items"."width" BETWEEN 40 AND 4000 AND "canvas_items"."height" BETWEEN 40 AND 4000),
	CONSTRAINT "canvas_items_note_check" CHECK (char_length("canvas_items"."note_text") <= 4000),
	CONSTRAINT "canvas_items_block_check" CHECK (char_length("canvas_items"."script_block_id") BETWEEN 1 AND 120),
	CONSTRAINT "canvas_items_tone_check" CHECK ("canvas_items"."tone" IN ('neutral', 'one', 'two', 'three'))
);
--> statement-breakpoint
CREATE TABLE "canvas_publication_edges" (
	"workspace_id" text NOT NULL,
	"publication_id" text NOT NULL,
	"from_ordinal" integer NOT NULL,
	"to_ordinal" integer NOT NULL,
	"style" text NOT NULL,
	CONSTRAINT "canvas_publication_edges_pkey" PRIMARY KEY("publication_id","from_ordinal","to_ordinal"),
	CONSTRAINT "canvas_publication_edges_style_check" CHECK ("canvas_publication_edges"."style" IN ('line', 'arrow'))
);
--> statement-breakpoint
CREATE TABLE "canvas_publication_items" (
	"workspace_id" text NOT NULL,
	"publication_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" text NOT NULL,
	"x" double precision NOT NULL,
	"y" double precision NOT NULL,
	"width" double precision NOT NULL,
	"height" double precision NOT NULL,
	"deliverable_id" text,
	"version_id" text,
	"storyboard_id" text,
	"storyboard_version_id" text,
	"storyboard_frame_id" text,
	"script_id" text,
	"script_version_id" text,
	"script_block_id" text,
	CONSTRAINT "canvas_publication_items_pkey" PRIMARY KEY("publication_id","ordinal"),
	CONSTRAINT "canvas_publication_items_kind_check" CHECK (CASE "canvas_publication_items"."kind"
        WHEN 'deliverable' THEN num_nonnulls("canvas_publication_items"."deliverable_id", "canvas_publication_items"."version_id") = 2 AND num_nonnulls("canvas_publication_items"."storyboard_id", "canvas_publication_items"."storyboard_version_id", "canvas_publication_items"."storyboard_frame_id", "canvas_publication_items"."script_id", "canvas_publication_items"."script_version_id", "canvas_publication_items"."script_block_id") = 0
        WHEN 'storyboard_frame' THEN num_nonnulls("canvas_publication_items"."storyboard_id", "canvas_publication_items"."storyboard_version_id", "canvas_publication_items"."storyboard_frame_id") = 3 AND num_nonnulls("canvas_publication_items"."deliverable_id", "canvas_publication_items"."version_id", "canvas_publication_items"."script_id", "canvas_publication_items"."script_version_id", "canvas_publication_items"."script_block_id") = 0
        WHEN 'script_block' THEN num_nonnulls("canvas_publication_items"."script_id", "canvas_publication_items"."script_version_id", "canvas_publication_items"."script_block_id") = 3 AND num_nonnulls("canvas_publication_items"."deliverable_id", "canvas_publication_items"."version_id", "canvas_publication_items"."storyboard_id", "canvas_publication_items"."storyboard_version_id", "canvas_publication_items"."storyboard_frame_id") = 0
        ELSE false END),
	CONSTRAINT "canvas_publication_items_size_check" CHECK ("canvas_publication_items"."width" BETWEEN 40 AND 4000 AND "canvas_publication_items"."height" BETWEEN 40 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "canvas_publications" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	"number" integer NOT NULL,
	"published_by_id" text NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvas_publications_number_key" UNIQUE("canvas_id","number"),
	CONSTRAINT "canvas_publications_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "canvas_publications_ws_canvas_id_key" UNIQUE("workspace_id","canvas_id","id"),
	CONSTRAINT "canvas_publications_id_uuid_check" CHECK ("canvas_publications"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);
--> statement-breakpoint
CREATE TABLE "canvases" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"current_publication_id" text,
	"created_by_id" text,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canvases_ws_project_key" UNIQUE("workspace_id","project_id"),
	CONSTRAINT "canvases_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "canvases_ws_project_id_key" UNIQUE("workspace_id","project_id","id"),
	CONSTRAINT "canvases_id_uuid_check" CHECK ("canvases"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);
--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_subject_check";--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT "comments_client_subject_check";--> statement-breakpoint
ALTER TABLE "share_links" DROP CONSTRAINT "share_links_scope_type_check";--> statement-breakpoint
ALTER TABLE "share_links" DROP CONSTRAINT "share_links_scope_check";--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "canvas_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "canvas_publication_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "canvas_item_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "canvas_ordinal" integer;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "pin_x" double precision;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "pin_y" double precision;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "pin_space" text;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "canvas_id" text;--> statement-breakpoint
-- The unique keys stand before the foreign keys that point at them; drizzle-kit put them after.
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_canvas_id_id_key" UNIQUE("workspace_id","canvas_id","id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_ws_project_id_key" UNIQUE("workspace_id","project_id","id");--> statement-breakpoint
ALTER TABLE "canvas_edges" ADD CONSTRAINT "canvas_edges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_edges" ADD CONSTRAINT "canvas_edges_ws_canvas_fk" FOREIGN KEY ("workspace_id","canvas_id") REFERENCES "public"."canvases"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_edges" ADD CONSTRAINT "canvas_edges_ws_from_fk" FOREIGN KEY ("workspace_id","canvas_id","from_item_id") REFERENCES "public"."canvas_items"("workspace_id","canvas_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_edges" ADD CONSTRAINT "canvas_edges_ws_to_fk" FOREIGN KEY ("workspace_id","canvas_id","to_item_id") REFERENCES "public"."canvas_items"("workspace_id","canvas_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_canvas_fk" FOREIGN KEY ("workspace_id","project_id","canvas_id") REFERENCES "public"."canvases"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_deliverable_fk" FOREIGN KEY ("workspace_id","project_id","deliverable_id") REFERENCES "public"."deliverables"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_version_fk" FOREIGN KEY ("workspace_id","deliverable_id","version_id") REFERENCES "public"."versions"("workspace_id","deliverable_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_file_fk" FOREIGN KEY ("workspace_id","project_id","project_file_id") REFERENCES "public"."project_files"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_task_fk" FOREIGN KEY ("workspace_id","project_id","task_id") REFERENCES "public"."tasks"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_script_fk" FOREIGN KEY ("workspace_id","project_id","script_id") REFERENCES "public"."scripts"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_storyboard_fk" FOREIGN KEY ("workspace_id","project_id","storyboard_id") REFERENCES "public"."storyboards"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_frame_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_frame_id") REFERENCES "public"."storyboard_frames"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_ws_comment_fk" FOREIGN KEY ("workspace_id","comment_id") REFERENCES "public"."comments"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_edges" ADD CONSTRAINT "canvas_publication_edges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_edges" ADD CONSTRAINT "canvas_publication_edges_ws_publication_fk" FOREIGN KEY ("workspace_id","publication_id") REFERENCES "public"."canvas_publications"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_edges" ADD CONSTRAINT "canvas_publication_edges_from_fk" FOREIGN KEY ("publication_id","from_ordinal") REFERENCES "public"."canvas_publication_items"("publication_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_edges" ADD CONSTRAINT "canvas_publication_edges_to_fk" FOREIGN KEY ("publication_id","to_ordinal") REFERENCES "public"."canvas_publication_items"("publication_id","ordinal") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_items" ADD CONSTRAINT "canvas_publication_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_items" ADD CONSTRAINT "canvas_publication_items_ws_publication_fk" FOREIGN KEY ("workspace_id","publication_id") REFERENCES "public"."canvas_publications"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_items" ADD CONSTRAINT "canvas_publication_items_ws_version_fk" FOREIGN KEY ("workspace_id","deliverable_id","version_id") REFERENCES "public"."versions"("workspace_id","deliverable_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_items" ADD CONSTRAINT "canvas_publication_items_ws_board_version_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_version_id") REFERENCES "public"."storyboard_versions"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_items" ADD CONSTRAINT "canvas_publication_items_ws_frame_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_frame_id") REFERENCES "public"."storyboard_frames"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_items" ADD CONSTRAINT "canvas_publication_items_ws_script_version_fk" FOREIGN KEY ("workspace_id","script_id","script_version_id") REFERENCES "public"."script_versions"("workspace_id","script_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publications" ADD CONSTRAINT "canvas_publications_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publications" ADD CONSTRAINT "canvas_publications_published_by_id_users_id_fk" FOREIGN KEY ("published_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publications" ADD CONSTRAINT "canvas_publications_ws_canvas_fk" FOREIGN KEY ("workspace_id","project_id","canvas_id") REFERENCES "public"."canvases"("workspace_id","project_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvases" ADD CONSTRAINT "canvases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvases" ADD CONSTRAINT "canvases_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvases" ADD CONSTRAINT "canvases_ws_project_fk" FOREIGN KEY ("workspace_id","project_id") REFERENCES "public"."projects"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "canvas_edges_ws_canvas_idx" ON "canvas_edges" USING btree ("workspace_id","canvas_id");--> statement-breakpoint
CREATE INDEX "canvas_items_ws_canvas_idx" ON "canvas_items" USING btree ("workspace_id","canvas_id");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_canvas_fk" FOREIGN KEY ("workspace_id","canvas_id") REFERENCES "public"."canvases"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_canvas_publication_fk" FOREIGN KEY ("workspace_id","canvas_id","canvas_publication_id") REFERENCES "public"."canvas_publications"("workspace_id","canvas_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_canvas_parent_fk" FOREIGN KEY ("workspace_id","canvas_id","parent_id") REFERENCES "public"."comments"("workspace_id","canvas_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_ws_canvas_fk" FOREIGN KEY ("workspace_id","canvas_id") REFERENCES "public"."canvases"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_workspace_canvas_created_idx" ON "comments" USING btree ("workspace_id","canvas_id","created_at") WHERE "comments"."canvas_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "share_links_workspace_canvas_idx" ON "share_links" USING btree ("workspace_id","canvas_id") WHERE "share_links"."canvas_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_pin_space_check" CHECK ("comments"."pin_space" IN ('board', 'item'));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_pin_range_check" CHECK (("comments"."pin_space" <> 'item' OR ("comments"."pin_x" BETWEEN 0 AND 1 AND "comments"."pin_y" BETWEEN 0 AND 1))
        AND ("comments"."pin_space" <> 'board' OR (abs("comments"."pin_x") <= 1000000 AND abs("comments"."pin_y") <= 1000000)));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_canvas_ordinal_check" CHECK ("comments"."canvas_ordinal" >= 0);--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_subject_check" CHECK (num_nonnulls("comments"."version_id", "comments"."task_id", "comments"."script_id", "comments"."storyboard_id", "comments"."canvas_id") = 1
        AND ("comments"."canvas_id" IS NOT NULL OR num_nonnulls("comments"."canvas_publication_id", "comments"."canvas_item_id", "comments"."canvas_ordinal", "comments"."pin_x", "comments"."pin_y", "comments"."pin_space") = 0)
        AND num_nonnulls("comments"."pin_x", "comments"."pin_y", "comments"."pin_space") IN (0, 3)
        AND ("comments"."version_id" IS NOT NULL OR num_nonnulls("comments"."frame", "comments"."frame_end") = 0)
        AND ("comments"."script_id" IS NOT NULL OR num_nonnulls("comments"."script_version_id", "comments"."script_block_id") = 0)
        AND ("comments"."storyboard_id" IS NOT NULL OR num_nonnulls("comments"."storyboard_version_id", "comments"."storyboard_frame_id") = 0)
        AND ("comments"."script_block_id" IS NULL OR char_length("comments"."script_block_id") BETWEEN 1 AND 120));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_client_subject_check" CHECK ("comments"."audience" <> 'client' OR num_nonnulls("comments"."version_id", "comments"."script_version_id", "comments"."storyboard_version_id", "comments"."canvas_publication_id") = 1);--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_type_check" CHECK ("share_links"."scope_type" IN ('deliverable', 'folder', 'project', 'script', 'storyboard', 'canvas'));--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_check" CHECK (CASE "share_links"."scope_type"
        WHEN 'deliverable' THEN "share_links"."deliverable_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."script_id" IS NULL AND "share_links"."storyboard_id" IS NULL AND "share_links"."canvas_id" IS NULL
        WHEN 'folder' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NOT NULL AND "share_links"."deliverable_id" IS NULL AND "share_links"."script_id" IS NULL AND "share_links"."storyboard_id" IS NULL AND "share_links"."canvas_id" IS NULL
        WHEN 'project' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."deliverable_id" IS NULL AND "share_links"."script_id" IS NULL AND "share_links"."storyboard_id" IS NULL AND "share_links"."canvas_id" IS NULL
        WHEN 'script' THEN "share_links"."script_id" IS NOT NULL AND num_nonnulls("share_links"."deliverable_id", "share_links"."project_id", "share_links"."folder_name", "share_links"."storyboard_id", "share_links"."canvas_id") = 0
        WHEN 'storyboard' THEN "share_links"."storyboard_id" IS NOT NULL AND num_nonnulls("share_links"."deliverable_id", "share_links"."project_id", "share_links"."folder_name", "share_links"."script_id", "share_links"."canvas_id") = 0
        WHEN 'canvas' THEN "share_links"."canvas_id" IS NOT NULL AND num_nonnulls("share_links"."deliverable_id", "share_links"."project_id", "share_links"."folder_name", "share_links"."script_id", "share_links"."storyboard_id") = 0
        ELSE false END);--> statement-breakpoint
-- Raw SQL from here: what drizzle-kit cannot write. ON DELETE SET NULL (column) clears the pin and keeps the comment.
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_canvas_item_fk" FOREIGN KEY ("workspace_id","canvas_id","canvas_item_id") REFERENCES "public"."canvas_items"("workspace_id","canvas_id","id") ON DELETE SET NULL ("canvas_item_id");--> statement-breakpoint
ALTER TABLE "canvases" ADD CONSTRAINT "canvases_current_publication_fk" FOREIGN KEY ("workspace_id","id","current_publication_id") REFERENCES "public"."canvas_publications"("workspace_id","canvas_id","id") DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
-- What was published is never rewritten. `pnpm db:roles` keeps this (`APPEND_ONLY_TABLES`).
REVOKE UPDATE, DELETE ON "canvas_publication_items", "canvas_publication_edges" FROM app_runtime;
