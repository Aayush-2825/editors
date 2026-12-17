ALTER TABLE "upload_sessions" DROP CONSTRAINT "upload_sessions_status_check";--> statement-breakpoint
ALTER TABLE "upload_reservations" ALTER COLUMN "upload_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ALTER COLUMN "s3_upload_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "result_project_file_id" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "folder_name" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "is_client_visible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "file_name" text NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "content_type" text NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "part_size_bytes" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "partial_hash" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "project_file_kind" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "failure_code" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "storage_cleaned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "versions" ADD COLUMN "original_file_name" text;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_ws_result_file_fk" FOREIGN KEY ("workspace_id","result_project_file_id") REFERENCES "public"."project_files"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_events_pending_idx" ON "outbox_events" USING btree ("event_type","created_at") WHERE "outbox_events"."processed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_status_check" CHECK ("upload_sessions"."status" IN ('open', 'completing', 'completed', 'aborted', 'expired'));
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_ws_task_fk" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "tasks" ("workspace_id", "id") ON DELETE SET NULL ("task_id");