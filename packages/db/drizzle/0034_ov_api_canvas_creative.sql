CREATE TABLE "canvas_publication_shapes" (
	"workspace_id" text NOT NULL,
	"publication_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" text NOT NULL,
	"color" text NOT NULL,
	"stroke_width" text,
	"geometry" jsonb NOT NULL,
	"text" text,
	"touches" integer[] NOT NULL,
	CONSTRAINT "canvas_publication_shapes_pkey" PRIMARY KEY("publication_id","ordinal"),
	CONSTRAINT "canvas_publication_shapes_kind_check" CHECK ("canvas_publication_shapes"."kind" IN ('stroke', 'line', 'arrow', 'rect', 'ellipse', 'text', 'section', 'edge_label')),
	CONSTRAINT "canvas_publication_shapes_style_check" CHECK (CASE WHEN "canvas_publication_shapes"."kind" IN ('stroke', 'line', 'arrow', 'rect', 'ellipse', 'text')
        THEN "canvas_publication_shapes"."color" IN ('ink', 'urgent', 'attention', 'success', 'info', 'progress') AND coalesce("canvas_publication_shapes"."stroke_width" IN ('thin', 'regular', 'thick'), false)
        ELSE "canvas_publication_shapes"."color" IN ('neutral', 'one', 'two', 'three') AND "canvas_publication_shapes"."stroke_width" IS NULL END),
	CONSTRAINT "canvas_publication_shapes_text_check" CHECK (CASE "canvas_publication_shapes"."kind"
        WHEN 'text' THEN coalesce(char_length("canvas_publication_shapes"."text") BETWEEN 1 AND 500, false)
        WHEN 'section' THEN coalesce(char_length("canvas_publication_shapes"."text") BETWEEN 1 AND 120, false)
        WHEN 'edge_label' THEN "canvas_publication_shapes"."text" IS NULL OR char_length("canvas_publication_shapes"."text") BETWEEN 1 AND 120
        ELSE "canvas_publication_shapes"."text" IS NULL END),
	CONSTRAINT "canvas_publication_shapes_geometry_check" CHECK (octet_length("canvas_publication_shapes"."geometry"::text) <= 65536)
);
--> statement-breakpoint
CREATE TABLE "canvas_shapes" (
	"id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"canvas_id" text NOT NULL,
	"kind" text NOT NULL,
	"color" text NOT NULL,
	"stroke_width" text NOT NULL,
	"geometry" jsonb NOT NULL,
	"z" integer NOT NULL,
	"created_by_id" text,
	"row_version" integer DEFAULT 0 NOT NULL,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_id" text,
	CONSTRAINT "canvas_shapes_pkey" PRIMARY KEY("workspace_id","canvas_id","id"),
	CONSTRAINT "canvas_shapes_id_uuid_check" CHECK ("canvas_shapes"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "canvas_shapes_kind_check" CHECK ("canvas_shapes"."kind" IN ('stroke', 'line', 'arrow', 'rect', 'ellipse', 'text')),
	CONSTRAINT "canvas_shapes_color_check" CHECK ("canvas_shapes"."color" IN ('ink', 'urgent', 'attention', 'success', 'info', 'progress')),
	CONSTRAINT "canvas_shapes_width_check" CHECK ("canvas_shapes"."stroke_width" IN ('thin', 'regular', 'thick')),
	CONSTRAINT "canvas_shapes_geometry_check" CHECK (jsonb_typeof("canvas_shapes"."geometry") = 'object' AND octet_length("canvas_shapes"."geometry"::text) <= 65536),
	CONSTRAINT "canvas_shapes_points_check" CHECK (CASE WHEN "canvas_shapes"."kind" <> 'stroke' THEN true WHEN jsonb_typeof("canvas_shapes"."geometry" -> 'points') = 'array' THEN jsonb_array_length("canvas_shapes"."geometry" -> 'points') BETWEEN 2 AND 2000 ELSE false END),
	CONSTRAINT "canvas_shapes_text_check" CHECK ("canvas_shapes"."kind" <> 'text' OR coalesce(char_length("canvas_shapes"."geometry" ->> 'text') BETWEEN 1 AND 500, false))
);
--> statement-breakpoint
ALTER TABLE "canvas_items" DROP CONSTRAINT "canvas_items_kind_check";--> statement-breakpoint
ALTER TABLE "canvas_items" DROP CONSTRAINT "canvas_items_size_check";--> statement-breakpoint
ALTER TABLE "user_view_preferences" DROP CONSTRAINT "user_view_preferences_scope_check";--> statement-breakpoint
ALTER TABLE "canvas_edges" ADD COLUMN "tone" text DEFAULT 'neutral' NOT NULL;--> statement-breakpoint
ALTER TABLE "canvas_items" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "canvas_publication_shapes" ADD CONSTRAINT "canvas_publication_shapes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_publication_shapes" ADD CONSTRAINT "canvas_publication_shapes_ws_publication_fk" FOREIGN KEY ("workspace_id","publication_id") REFERENCES "public"."canvas_publications"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_shapes" ADD CONSTRAINT "canvas_shapes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_shapes" ADD CONSTRAINT "canvas_shapes_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_shapes" ADD CONSTRAINT "canvas_shapes_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_shapes" ADD CONSTRAINT "canvas_shapes_ws_canvas_fk" FOREIGN KEY ("workspace_id","canvas_id") REFERENCES "public"."canvases"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "canvas_shapes_ws_canvas_idx" ON "canvas_shapes" USING btree ("workspace_id","canvas_id","created_at","id");--> statement-breakpoint
CREATE INDEX "canvas_shapes_ws_deleted_idx" ON "canvas_shapes" USING btree ("workspace_id","deleted_at") WHERE "canvas_shapes"."deleted_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "canvas_edges" ADD CONSTRAINT "canvas_edges_tone_check" CHECK ("canvas_edges"."tone" IN ('neutral', 'one', 'two', 'three'));--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_title_check" CHECK (char_length("canvas_items"."title") BETWEEN 1 AND 120);--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_kind_check" CHECK (CASE "canvas_items"."kind"
    WHEN 'deliverable' THEN num_nonnulls("canvas_items"."deliverable_id") = 1 AND num_nonnulls("canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'project_file' THEN num_nonnulls("canvas_items"."project_file_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'storyboard_frame' THEN num_nonnulls("canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id") = 2 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."comment_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'script' THEN num_nonnulls("canvas_items"."script_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'script_block' THEN num_nonnulls("canvas_items"."script_id", "canvas_items"."script_block_id") = 2 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'task' THEN num_nonnulls("canvas_items"."task_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'comment' THEN num_nonnulls("canvas_items"."comment_id") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."note_text", "canvas_items"."title") = 0
    WHEN 'note' THEN num_nonnulls("canvas_items"."note_text") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."title") = 0
    WHEN 'section' THEN num_nonnulls("canvas_items"."title") = 1 AND num_nonnulls("canvas_items"."deliverable_id", "canvas_items"."version_id", "canvas_items"."project_file_id", "canvas_items"."task_id", "canvas_items"."script_id", "canvas_items"."script_block_id", "canvas_items"."storyboard_id", "canvas_items"."storyboard_frame_id", "canvas_items"."comment_id", "canvas_items"."note_text") = 0
    ELSE false END);--> statement-breakpoint
ALTER TABLE "canvas_items" ADD CONSTRAINT "canvas_items_size_check" CHECK (CASE "canvas_items"."kind" WHEN 'section' THEN "canvas_items"."width" BETWEEN 40 AND 20000 AND "canvas_items"."height" BETWEEN 40 AND 20000 ELSE "canvas_items"."width" BETWEEN 40 AND 4000 AND "canvas_items"."height" BETWEEN 40 AND 4000 END);--> statement-breakpoint
ALTER TABLE "user_view_preferences" ADD CONSTRAINT "user_view_preferences_scope_check" CHECK ("user_view_preferences"."scope" IN ('clients', 'containers', 'edited', 'raw', 'tasks', 'shares', 'tree', 'scripts'));--> statement-breakpoint
ALTER TABLE "video_annotations" ADD CONSTRAINT "video_annotations_elements_check" CHECK (CASE WHEN jsonb_typeof("video_annotations"."elements") = 'array' THEN jsonb_array_length("video_annotations"."elements") <= 200 AND octet_length("video_annotations"."elements"::text) <= 262144 ELSE false END);--> statement-breakpoint
REVOKE UPDATE, DELETE ON "canvas_publication_shapes" FROM app_runtime;
