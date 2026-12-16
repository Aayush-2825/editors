-- A8 (ARCHITECTURE §6.4, §6.5, §7.2, D6, Invariant 14).
-- 1. The A7a outbox (text id, event_type, idempotency_key, processed_at) is replaced by the
--    §7.2 shape. Every old row is carried over, none is lost: unprocessed
--    `version.transcode_requested` rows become `pending` (the new relay sends them on), processed
--    rows become `published` history with their old key kept in the payload. Any other
--    unprocessed type stops the migration.
-- 2. `processed_events` and `email_deliveries` (consumer idempotency), and
--    `notifications.source_event_id`.
-- 3. Every foreign key of `editor_ledger_entries` becomes NO ACTION: referential actions run as
--    the table owner and would delete or rewrite ledger rows past the REVOKE on `app_runtime`.
-- 4. Encode claim on `versions` and cleanup counters on `upload_sessions` (A7a deferrals).

ALTER TABLE "outbox_events" RENAME TO "outbox_events_a7a";--> statement-breakpoint
ALTER INDEX "outbox_events_pkey" RENAME TO "outbox_events_a7a_pkey";--> statement-breakpoint
ALTER INDEX "outbox_events_ws_idem_uidx" RENAME TO "outbox_events_a7a_ws_idem_uidx";--> statement-breakpoint
ALTER INDEX "outbox_events_pending_idx" RENAME TO "outbox_events_a7a_pending_idx";--> statement-breakpoint
ALTER TABLE "outbox_events_a7a" RENAME CONSTRAINT "outbox_events_workspace_id_workspaces_id_fk" TO "outbox_events_a7a_workspace_id_fk";--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "outbox_events_a7a"
     WHERE "processed_at" IS NULL AND "event_type" <> 'version.transcode_requested'
  ) THEN
    RAISE EXCEPTION 'outbox_events holds unprocessed events of a type A8 cannot carry over; relay them first';
  END IF;
END
$$;--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "outbox_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" text NOT NULL,
	"type" text NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"aggregate_seq" integer NOT NULL,
	"actor" jsonb,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_until" timestamp with time zone,
	"last_error" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_events_status_check" CHECK ("outbox_events"."status" IN ('pending', 'claimed', 'published', 'dead'))
);
--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_pending" ON "outbox_events" USING btree ("next_attempt_at","id") WHERE "outbox_events"."status" IN ('pending', 'claimed');--> statement-breakpoint
CREATE INDEX "outbox_events_occurred_idx" ON "outbox_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "outbox_events_aggregate_idx" ON "outbox_events" USING btree ("aggregate_type","aggregate_id");--> statement-breakpoint
INSERT INTO "outbox_events" (
  "workspace_id", "type", "schema_version", "aggregate_type", "aggregate_id", "aggregate_seq",
  "actor", "payload", "status", "attempts", "next_attempt_at", "occurred_at", "published_at"
)
SELECT
  o."workspace_id",
  o."event_type",
  1,
  CASE o."event_type"
    WHEN 'version.transcode_requested' THEN 'version'
    WHEN 'script.converted_to_project' THEN 'script'
    ELSE 'legacy'
  END,
  COALESCE(
    CASE o."event_type"
      WHEN 'version.transcode_requested' THEN o."payload" ->> 'versionId'
      WHEN 'script.converted_to_project' THEN o."payload" ->> 'scriptId'
    END,
    o."id"
  ),
  COALESCE(v."event_seq", 0),
  NULL,
  CASE
    WHEN o."processed_at" IS NULL THEN o."payload"
    ELSE o."payload" || jsonb_build_object('legacyId', o."id", 'legacyIdempotencyKey', o."idempotency_key")
  END,
  CASE WHEN o."processed_at" IS NULL THEN 'pending' ELSE 'published' END,
  0,
  now(),
  o."created_at",
  o."processed_at"
FROM "outbox_events_a7a" o
LEFT JOIN "versions" v
  ON o."event_type" = 'version.transcode_requested'
 AND v."workspace_id" = o."workspace_id"
 AND v."id" = o."payload" ->> 'versionId'
ORDER BY o."created_at", o."id";--> statement-breakpoint
DO $$
DECLARE
  old_total bigint;
  old_pending bigint;
  new_total bigint;
  new_pending bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE "processed_at" IS NULL) INTO old_total, old_pending FROM "outbox_events_a7a";
  SELECT count(*), count(*) FILTER (WHERE "status" = 'pending') INTO new_total, new_pending FROM "outbox_events";
  IF old_total <> new_total OR old_pending <> new_pending THEN
    RAISE EXCEPTION 'outbox carry-over mismatch: % rows (% pending) became % (% pending)',
      old_total, old_pending, new_total, new_pending;
  END IF;
  RAISE NOTICE 'outbox carry-over: % rows, % pending transcode requests', new_total, new_pending;
END
$$;--> statement-breakpoint
DROP TABLE "outbox_events_a7a";--> statement-breakpoint
CREATE TABLE "processed_events" (
	"consumer" text NOT NULL,
	"event_id" bigint NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_events_pkey" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "email_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"event_id" bigint NOT NULL,
	"recipient_kind" text NOT NULL,
	"recipient" text NOT NULL,
	"template" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"provider_message_id" text,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_deliveries_ws_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "email_deliveries_id_uuid_check" CHECK ("email_deliveries"."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "email_deliveries_status_check" CHECK ("email_deliveries"."status" IN ('pending', 'sending', 'sent', 'failed', 'suppressed', 'unknown')),
	CONSTRAINT "email_deliveries_recipient_kind_check" CHECK ("email_deliveries"."recipient_kind" IN ('user', 'email'))
);
--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "email_deliveries_once_uidx" ON "email_deliveries" USING btree ("event_id","recipient","template");--> statement-breakpoint
CREATE INDEX "email_deliveries_status_idx" ON "email_deliveries" USING btree ("status","updated_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "source_event_id" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_source_event_uidx" ON "notifications" USING btree ("workspace_id","user_id","source_event_id","type") WHERE "notifications"."source_event_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "transcode_claimed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "transcode_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "cleanup_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "cleanup_next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "cleanup_dead_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_workspace_id_workspaces_id_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_editor_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_task_id_tasks_id_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_created_by_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_ws_project_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_ws_task_fk";--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_editor_user_id_users_id_fk" FOREIGN KEY ("editor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id");--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_task_fk" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "tasks" ("workspace_id", "id");
