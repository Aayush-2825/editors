CREATE TABLE "guest_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"share_link_id" text NOT NULL,
	"guest_identity_id" text NOT NULL,
	"display_name" text NOT NULL,
	"token_hash" text NOT NULL,
	"verified_at" timestamp with time zone,
	"otp_hash" text,
	"otp_expires_at" timestamp with time zone,
	"otp_attempts" integer DEFAULT 0 NOT NULL,
	"otp_last_sent_at" timestamp with time zone,
	"otp_sends" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_sessions_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "guest_sessions_id_uuid_check" CHECK ("guest_sessions"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "guest_sessions_display_name_length_check" CHECK (char_length("guest_sessions"."display_name") BETWEEN 1 AND 100),
	CONSTRAINT "guest_sessions_otp_attempts_check" CHECK ("guest_sessions"."otp_attempts" BETWEEN 0 AND 5),
	CONSTRAINT "guest_sessions_otp_pair_check" CHECK (("guest_sessions"."otp_hash" IS NULL) = ("guest_sessions"."otp_expires_at" IS NULL)),
	CONSTRAINT "guest_sessions_expiry_check" CHECK ("guest_sessions"."expires_at" <= "guest_sessions"."created_at" + interval '7 days')
);
--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "passcode_algo" text;--> statement-breakpoint
-- Links made before this migration: SHA-256 salted with the link id. Sets a new column only.
UPDATE "share_links" SET "passcode_algo" = 'sha256' WHERE "passcode_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_ws_share_link_fk" FOREIGN KEY ("workspace_id","share_link_id") REFERENCES "public"."share_links"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_ws_guest_identity_fk" FOREIGN KEY ("workspace_id","guest_identity_id") REFERENCES "public"."guest_identities"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_sessions_link_active_idx" ON "guest_sessions" USING btree ("workspace_id","share_link_id") WHERE "guest_sessions"."revoked_at" IS NULL;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_passcode_algo_check" CHECK (CASE WHEN "share_links"."passcode_hash" IS NULL THEN "share_links"."passcode_algo" IS NULL
        ELSE "share_links"."passcode_algo" IS NOT NULL AND "share_links"."passcode_algo" IN ('sha256', 'argon2id') END);--> statement-breakpoint
-- Runtime grants (§7.3), stated as in 0020 for a database migrated by another owner.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.guest_sessions TO app_runtime;
  END IF;
END
$$;