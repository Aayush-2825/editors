ALTER TABLE "guest_sessions" DROP CONSTRAINT "guest_sessions_ws_guest_identity_fk";
--> statement-breakpoint
ALTER TABLE "comments" ALTER COLUMN "version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "email_deliveries" ALTER COLUMN "event_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "guest_name" text;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "share_link_id" text;--> statement-breakpoint
ALTER TABLE "guest_identities" ADD COLUMN "emails_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "grouped_into_id" text;--> statement-breakpoint
ALTER TABLE "review_decisions" ADD COLUMN "guest_name" text;--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "token_key_id" text;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "external_opened_at" timestamp with time zone;--> statement-breakpoint
-- The unique keys stand before the foreign keys that point at them; drizzle-kit put them after.
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_task_id_id_key" UNIQUE("workspace_id","task_id","id");--> statement-breakpoint
ALTER TABLE "guest_identities" ADD CONSTRAINT "guest_identities_ws_link_id_key" UNIQUE("workspace_id","share_link_id","id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ws_user_id_key" UNIQUE("workspace_id","user_id","id");--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_task_fk" FOREIGN KEY ("workspace_id","task_id") REFERENCES "public"."tasks"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_task_parent_fk" FOREIGN KEY ("workspace_id","task_id","parent_id") REFERENCES "public"."comments"("workspace_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_ws_share_link_fk" FOREIGN KEY ("workspace_id","share_link_id") REFERENCES "public"."share_links"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_ws_link_identity_fk" FOREIGN KEY ("workspace_id","share_link_id","guest_identity_id") REFERENCES "public"."guest_identities"("workspace_id","share_link_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_grouped_into_fk" FOREIGN KEY ("workspace_id","user_id","grouped_into_id") REFERENCES "public"."notifications"("workspace_id","user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_workspace_task_created_idx" ON "comments" USING btree ("workspace_id","task_id","created_at") WHERE "comments"."task_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "email_deliveries_share_link_idx" ON "email_deliveries" USING btree ("workspace_id","share_link_id") WHERE "email_deliveries"."share_link_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "guest_sessions_link_identity_idx" ON "guest_sessions" USING btree ("workspace_id","share_link_id","guest_identity_id");--> statement-breakpoint
CREATE INDEX "notifications_inbox_idx" ON "notifications" USING btree ("workspace_id","user_id","created_at","id") WHERE "notifications"."archived_at" IS NULL AND "notifications"."grouped_into_id" IS NULL;--> statement-breakpoint
CREATE INDEX "notifications_grouped_into_idx" ON "notifications" USING btree ("workspace_id","grouped_into_id") WHERE "notifications"."grouped_into_id" IS NOT NULL;--> statement-breakpoint
-- What a guest wrote keeps the name shown today. Fills the new columns only. Nothing bounded an
-- identity's name, and no key holds the identity of an old decision.
UPDATE "comments" c SET "guest_name" = coalesce(nullif(left(g."display_name", 100), ''), 'Guest')
  FROM "guest_identities" g WHERE g."id" = c."guest_identity_id" AND g."workspace_id" = c."workspace_id";--> statement-breakpoint
UPDATE "review_decisions" d SET "guest_name" = coalesce((SELECT nullif(left(g."display_name", 100), '')
  FROM "guest_identities" g WHERE g."id" = d."decided_by_id" AND g."workspace_id" = d."workspace_id"), 'Guest')
  WHERE d."decided_by_kind" = 'guest';--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_subject_check" CHECK (num_nonnulls("comments"."version_id", "comments"."task_id") = 1
        AND ("comments"."version_id" IS NOT NULL OR num_nonnulls("comments"."frame", "comments"."frame_end") = 0));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_client_subject_check" CHECK ("comments"."audience" <> 'client' OR "comments"."version_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_guest_name_check" CHECK (CASE WHEN "comments"."guest_identity_id" IS NOT NULL THEN "comments"."guest_name" IS NOT NULL AND char_length("comments"."guest_name") BETWEEN 1 AND 100
        ELSE "comments"."guest_name" IS NULL END);--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_event_check" CHECK ("email_deliveries"."event_id" IS NOT NULL OR "email_deliveries"."template" = 'guest_code');--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_otp_sends_check" CHECK ("guest_sessions"."otp_sends" >= 0);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_not_into_itself" CHECK ("notifications"."grouped_into_id" <> "notifications"."id");--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_label_check" CHECK (char_length(btrim("share_links"."label")) BETWEEN 1 AND 120);--> statement-breakpoint
ALTER TABLE "review_decisions" ADD CONSTRAINT "rd_guest_name_check" CHECK (CASE WHEN "review_decisions"."decided_by_kind" = 'guest' THEN "review_decisions"."guest_name" IS NOT NULL AND char_length("review_decisions"."guest_name") BETWEEN 1 AND 100
        ELSE "review_decisions"."guest_name" IS NULL END);