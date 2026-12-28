-- Raw SQL: preflight, before anything changes. A channel that fits no kind would fail every later
-- write of its row, the trigger's included. A workspace channel with a project is narrowed below, as
-- nobody gains by that. The rest need a person: a project channel without a project, a direct message
-- with one, and a client channel with no company to belong to.
DO $$
DECLARE found int; named text;
BEGIN
  SELECT count(*), string_agg(c."id", ', ' ORDER BY c."id") INTO found, named FROM "channels" c
    WHERE (c."kind" = 'project' AND c."project_id" IS NULL) OR (c."kind" = 'dm' AND c."project_id" IS NOT NULL)
      OR (c."kind" = 'client' AND NOT EXISTS (SELECT 1 FROM "projects" p WHERE p."workspace_id" = c."workspace_id" AND p."id" = c."project_id" AND p."client_id" IS NOT NULL));
  IF found > 0 THEN
    RAISE EXCEPTION '0031 preflight: % channel(s) that fit no kind (project without a project, dm with one, client without a company): %', found, named;
  END IF;
END $$;--> statement-breakpoint
UPDATE "channels" SET "kind" = 'project' WHERE "kind" = 'workspace' AND "project_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE "message_mentions" (
	"workspace_id" text NOT NULL,
	"message_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_mentions_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "message_references" (
	"workspace_id" text NOT NULL,
	"message_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"kind" text NOT NULL,
	"task_id" text,
	"comment_id" text,
	"project_file_id" text,
	"deliverable_id" text,
	"version_id" text,
	"script_id" text,
	"script_block_id" text,
	"storyboard_id" text,
	"storyboard_frame_id" text,
	"frame" integer,
	CONSTRAINT "message_references_message_id_ordinal_pk" PRIMARY KEY("message_id","ordinal"),
	CONSTRAINT "message_references_ordinal_check" CHECK ("message_references"."ordinal" BETWEEN 0 AND 9),
	CONSTRAINT "message_references_kind_check" CHECK (CASE "message_references"."kind"
        WHEN 'task' THEN "message_references"."task_id" IS NOT NULL AND num_nonnulls("message_references"."comment_id", "message_references"."project_file_id", "message_references"."deliverable_id", "message_references"."version_id", "message_references"."script_id", "message_references"."script_block_id", "message_references"."storyboard_id", "message_references"."storyboard_frame_id", "message_references"."frame") = 0
        WHEN 'comment' THEN "message_references"."comment_id" IS NOT NULL AND num_nonnulls("message_references"."task_id", "message_references"."project_file_id", "message_references"."deliverable_id", "message_references"."version_id", "message_references"."script_id", "message_references"."script_block_id", "message_references"."storyboard_id", "message_references"."storyboard_frame_id", "message_references"."frame") = 0
        WHEN 'project_file' THEN "message_references"."project_file_id" IS NOT NULL AND num_nonnulls("message_references"."task_id", "message_references"."comment_id", "message_references"."deliverable_id", "message_references"."version_id", "message_references"."script_id", "message_references"."script_block_id", "message_references"."storyboard_id", "message_references"."storyboard_frame_id", "message_references"."frame") = 0
        WHEN 'deliverable' THEN "message_references"."deliverable_id" IS NOT NULL AND ("message_references"."frame" IS NULL OR ("message_references"."version_id" IS NOT NULL AND "message_references"."frame" >= 0)) AND num_nonnulls("message_references"."task_id", "message_references"."comment_id", "message_references"."project_file_id", "message_references"."script_id", "message_references"."script_block_id", "message_references"."storyboard_id", "message_references"."storyboard_frame_id") = 0
        WHEN 'script' THEN "message_references"."script_id" IS NOT NULL AND ("message_references"."script_block_id" IS NULL OR char_length("message_references"."script_block_id") BETWEEN 1 AND 120) AND num_nonnulls("message_references"."task_id", "message_references"."comment_id", "message_references"."project_file_id", "message_references"."deliverable_id", "message_references"."version_id", "message_references"."storyboard_id", "message_references"."storyboard_frame_id", "message_references"."frame") = 0
        WHEN 'storyboard_frame' THEN num_nonnulls("message_references"."storyboard_id", "message_references"."storyboard_frame_id") = 2 AND num_nonnulls("message_references"."task_id", "message_references"."comment_id", "message_references"."project_file_id", "message_references"."deliverable_id", "message_references"."version_id", "message_references"."script_id", "message_references"."script_block_id", "message_references"."frame") = 0
        ELSE false END)
);
--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN "last_read_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN "notify" text DEFAULT 'mentions' NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_members" ADD COLUMN "left_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "last_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "dm_key" text;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "permission_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "event_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Raw SQL: the legacy log gets its places, by time and then id, before the unique key is added. Nothing is removed.
UPDATE "messages" AS m SET "seq" = n.seq
  FROM (SELECT "id", row_number() OVER (PARTITION BY "channel_id" ORDER BY "created_at", "id") AS seq FROM "messages") AS n
  WHERE m."id" = n."id";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "client_message_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "body_json" jsonb;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_ws_client_fk" FOREIGN KEY ("workspace_id","client_id") REFERENCES "public"."clients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_ws_message_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."messages"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_message_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."messages"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_comment_fk" FOREIGN KEY ("workspace_id","comment_id") REFERENCES "public"."comments"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_file_fk" FOREIGN KEY ("workspace_id","project_file_id") REFERENCES "public"."project_files"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_deliverable_fk" FOREIGN KEY ("workspace_id","deliverable_id") REFERENCES "public"."deliverables"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_version_fk" FOREIGN KEY ("workspace_id","version_id") REFERENCES "public"."versions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_script_fk" FOREIGN KEY ("workspace_id","script_id") REFERENCES "public"."scripts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_references" ADD CONSTRAINT "message_references_ws_frame_fk" FOREIGN KEY ("workspace_id","storyboard_id","storyboard_frame_id") REFERENCES "public"."storyboard_frames"("workspace_id","storyboard_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_mentions_ws_user_created_idx" ON "message_mentions" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "channel_members_ws_user_idx" ON "channel_members" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_ws_dm_key_uidx" ON "channels" USING btree ("workspace_id","dm_key") WHERE "channels"."dm_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "channels_default_uidx" ON "channels" USING btree ("workspace_id","project_id","kind",coalesce("client_id", '')) WHERE "channels"."is_default";--> statement-breakpoint
CREATE INDEX "messages_search_idx" ON "messages" USING gin ("search");--> statement-breakpoint
CREATE INDEX "messages_ws_thread_idx" ON "messages" USING btree ("workspace_id","channel_id","thread_parent_id") WHERE "messages"."thread_parent_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_seq_key" UNIQUE("channel_id","seq");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_channel_author_client_key" UNIQUE("channel_id","author_user_id","client_message_id");--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_notify_check" CHECK ("channel_members"."notify" IN ('all', 'mentions', 'none'));--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_kind_check" CHECK ("channels"."kind" IN ('workspace', 'project', 'dm', 'client'));--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_dm_key_check" CHECK ("channels"."dm_key" IS NULL OR "channels"."kind" = 'dm');--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_client_message_id_check" CHECK (char_length("messages"."client_message_id") BETWEEN 1 AND 100);--> statement-breakpoint
-- Raw SQL from here: what drizzle-kit cannot write.
-- A client channel written before this belongs to the company its project is of now.
UPDATE "channels" AS c SET "client_id" = p."client_id" FROM "projects" AS p
  WHERE c."kind" = 'client' AND p."workspace_id" = c."workspace_id" AND p."id" = c."project_id";--> statement-breakpoint
UPDATE "channels" AS c SET "last_seq" = n.seq FROM (SELECT "channel_id", max("seq") AS seq FROM "messages" GROUP BY "channel_id") AS n WHERE c."id" = n."channel_id";--> statement-breakpoint
UPDATE "channel_members" AS cm SET "last_read_seq" = coalesce((SELECT max(m."seq") FROM "messages" m WHERE m."channel_id" = cm."channel_id" AND m."created_at" <= cm."last_read_at"), 0)
  WHERE cm."last_read_at" IS NOT NULL;--> statement-breakpoint
-- Two people have one direct message. Where there are two, both stay and the newer one takes the key.
UPDATE "channels" AS c SET "dm_key" = k.key FROM (
  SELECT "channel_id", key, row_number() OVER (PARTITION BY "workspace_id", key ORDER BY "created_at" DESC, "channel_id" DESC) AS nth FROM (
    SELECT ch."workspace_id", ch."id" AS "channel_id", ch."created_at", string_agg(cm."user_id", ',' ORDER BY cm."user_id" COLLATE "C") AS key
    FROM "channels" ch JOIN "channel_members" cm ON cm."channel_id" = ch."id"
    WHERE ch."kind" = 'dm' GROUP BY ch."workspace_id", ch."id", ch."created_at" HAVING count(*) >= 2
  ) AS members
) AS k WHERE c."id" = k."channel_id" AND k.nth = 1;--> statement-breakpoint
-- Old attachments are titles and URLs a browser sent. The titles stay, as text; no URL is shown again.
UPDATE "messages" AS m SET "body" = m."body" || E'\n' || t.titles FROM (
  SELECT x."id", string_agg(a.item ->> 'title', E'\n') AS titles
  FROM "messages" x, jsonb_array_elements(CASE WHEN jsonb_typeof(x."attachments") = 'array' THEN x."attachments" ELSE '[]'::jsonb END) AS a(item)
  WHERE coalesce(a.item ->> 'title', '') <> '' GROUP BY x."id"
) AS t WHERE m."id" = t."id" AND char_length(m."body") + char_length(t.titles) < 4000;--> statement-breakpoint
UPDATE "messages" SET "body_json" = jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', "body")))))
  WHERE "body_json" IS NULL AND "body" <> '';--> statement-breakpoint
-- Added after every backfill above. NOT VALID: old rows are not read again, new writes are checked.
ALTER TABLE "channels" ADD CONSTRAINT "channels_client_check" CHECK (("channels"."kind" = 'client') = ("channels"."client_id" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_project_check" CHECK (("channels"."kind" IN ('project', 'client')) = ("channels"."project_id" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_emoji_check" CHECK ("message_reactions"."emoji" IN ('👍', '❤️', '🔥', '🎬', '✅', '👀')) NOT VALID;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_body_check" CHECK (char_length("messages"."body") <= 4000) NOT VALID;--> statement-breakpoint
-- The next place in the channel is taken with the channel's row lock, held to commit: no gap, no repeat,
-- and no message commits behind one a reader has already seen. A writer that knows no `seq` gets one too.
CREATE FUNCTION "messages_assign_seq"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."seq" = 0 THEN
    UPDATE "channels" SET "last_seq" = "last_seq" + 1 WHERE "id" = NEW."channel_id" RETURNING "last_seq" INTO NEW."seq";
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "messages_assign_seq" BEFORE INSERT ON "messages" FOR EACH ROW EXECUTE FUNCTION "messages_assign_seq"();
