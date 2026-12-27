CREATE TABLE "comment_mentions" (
	"workspace_id" text NOT NULL,
	"comment_id" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_mentions_comment_id_user_id_pk" PRIMARY KEY("comment_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "about_comment_id" text;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "digest_sent_for" date;--> statement-breakpoint
ALTER TABLE "comment_mentions" ADD CONSTRAINT "comment_mentions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_mentions" ADD CONSTRAINT "comment_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_mentions" ADD CONSTRAINT "comment_mentions_ws_comment_fk" FOREIGN KEY ("workspace_id","comment_id") REFERENCES "public"."comments"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_mentions_ws_user_created_idx" ON "comment_mentions" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_about_fk" FOREIGN KEY ("workspace_id","about_comment_id") REFERENCES "public"."comments"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comments_ws_about_uidx" ON "comments" USING btree ("workspace_id","about_comment_id") WHERE "comments"."about_comment_id" IS NOT NULL AND "comments"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_about_internal_check" CHECK ("comments"."about_comment_id" IS NULL OR "comments"."audience" = 'internal');--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_time_zone_check" CHECK (char_length("notification_preferences"."time_zone") BETWEEN 1 AND 64);--> statement-breakpoint
-- A client's daily digest is off until they ask for it (CONVERSATIONS-PLAN Q4).
UPDATE "notification_preferences" SET "email_daily_digest" = false FROM "workspace_members"
WHERE "workspace_members"."workspace_id" = "notification_preferences"."workspace_id"
  AND "workspace_members"."user_id" = "notification_preferences"."user_id"
  AND "workspace_members"."role" = 'client_reviewer';
