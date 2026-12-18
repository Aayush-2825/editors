-- A4.2 (ARCHITECTURE §7.1, §6.7, D6, D9, Invariants 2, 13, 14): renames, drops and
-- type changes. Hand-written: drizzle-kit's rename prompts cannot be driven without a
-- TTY. The snapshot (0011_snapshot.json) was built from tables.ts, and a second
-- `db:generate` reports no changes. Every rename keeps rows and UUIDs; old values are
-- carried into their replacement columns before the old columns are dropped.
-- Constraints that already reference the renamed tables (deliverables_current_version_fk,
-- rr_*, upload_sessions_*, comments_ws_guest_identity_fk) follow the renames.

-- 1. The ledger is append-only (Invariant 14): deleting a deliverable that has ledger
--    entries must fail, not rewrite the entry. Was ON DELETE SET NULL (deliverable_id)
--    in 0010. editor_ledger_entries_ws_review_request_fk is already NO ACTION (0010).
ALTER TABLE "editor_ledger_entries" DROP CONSTRAINT "editor_ledger_entries_ws_deliverable_fk";
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_deliverable_fk" FOREIGN KEY ("workspace_id","deliverable_id") REFERENCES "public"."video_assets"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

-- 2. video_approvals is superseded by review_request_reviewers + review_decisions.
DROP TABLE "video_approvals" CASCADE;
--> statement-breakpoint

-- 3. video_assets -> deliverables.
ALTER TABLE "video_assets" RENAME TO "deliverables";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME COLUMN "title" TO "name";
--> statement-breakpoint
-- Clients saw a version only when both the deliverable and the version were visible.
-- The flag now lives on the version alone, so nothing becomes newly visible (Invariant 13).
UPDATE "video_versions" SET "is_client_visible" = false
FROM "deliverables"
WHERE "video_versions"."asset_id" = "deliverables"."id"
  AND "video_versions"."is_client_visible"
  AND NOT "deliverables"."is_client_visible";
--> statement-breakpoint
-- Non-edit files become project_files in the upload port; existing rows stay deliverables.
ALTER TABLE "deliverables" DROP COLUMN "asset_kind";
--> statement-breakpoint
ALTER TABLE "deliverables" DROP COLUMN "is_client_visible";
--> statement-breakpoint
ALTER INDEX "video_assets_pkey" RENAME TO "deliverables_pkey";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_ws_id_key" TO "deliverables_ws_id_key";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_workspace_id_workspaces_id_fk" TO "deliverables_workspace_id_workspaces_id_fk";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_project_id_projects_id_fk" TO "deliverables_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_task_id_tasks_id_fk" TO "deliverables_task_id_tasks_id_fk";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_created_by_id_users_id_fk" TO "deliverables_created_by_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_payable_editor_id_users_id_fk" TO "deliverables_payable_editor_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_ws_project_fk" TO "deliverables_ws_project_fk";
--> statement-breakpoint
ALTER TABLE "deliverables" RENAME CONSTRAINT "video_assets_ws_task_fk" TO "deliverables_ws_task_fk";
--> statement-breakpoint
ALTER INDEX "video_assets_workspace_project_updated_idx" RENAME TO "deliverables_workspace_project_updated_idx";
--> statement-breakpoint
ALTER INDEX "video_assets_workspace_folder_idx" RENAME TO "deliverables_workspace_folder_idx";
--> statement-breakpoint
-- Full-text index (raw SQL, as in 0007) re-created on the renamed column.
DROP INDEX IF EXISTS "video_assets_title_fts_idx";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deliverables_name_fts_idx" ON "deliverables" USING gin (to_tsvector('english', "name"));
--> statement-breakpoint

-- 4. video_versions -> versions.
ALTER TABLE "video_versions" RENAME TO "versions";
--> statement-breakpoint
ALTER TABLE "versions" RENAME COLUMN "asset_id" TO "deliverable_id";
--> statement-breakpoint
ALTER TABLE "versions" RENAME COLUMN "original_object_key" TO "original_key";
--> statement-breakpoint
ALTER TABLE "versions" RENAME COLUMN "file_size_bytes" TO "size_bytes";
--> statement-breakpoint
ALTER TABLE "versions" RENAME COLUMN "created_by_id" TO "uploaded_by";
--> statement-breakpoint
-- transcode_status -> processing_status, where code has not already set it.
UPDATE "versions" SET "processing_status" = CASE "transcode_status" WHEN 'queued' THEN 'processing' ELSE "transcode_status" END
WHERE "processing_status" = 'uploading' AND "transcode_status" <> 'uploading';
--> statement-breakpoint
-- Integer fps / duration_ms -> rational fps and a frame count.
UPDATE "versions" SET "fps_num" = "fps", "fps_den" = 1
WHERE "fps_num" IS NULL AND "fps" > 0;
--> statement-breakpoint
UPDATE "versions" SET "duration_frames" = round("duration_ms" * "fps_num"::numeric / "fps_den" / 1000)::integer
WHERE "duration_frames" IS NULL AND "duration_ms" IS NOT NULL AND "fps_num" IS NOT NULL AND "fps_den" > 0;
--> statement-breakpoint
-- A version keeps its uploader. Fall back to the deliverable's creator; if neither is
-- known the NOT NULL below fails and the migration stops without changing anything.
UPDATE "versions" SET "uploaded_by" = "deliverables"."created_by_id"
FROM "deliverables"
WHERE "versions"."uploaded_by" IS NULL AND "deliverables"."id" = "versions"."deliverable_id";
--> statement-breakpoint
ALTER TABLE "versions" ALTER COLUMN "uploaded_by" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "versions" DROP CONSTRAINT "video_versions_created_by_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "versions" ADD CONSTRAINT "versions_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER INDEX "video_versions_pkey" RENAME TO "versions_pkey";
--> statement-breakpoint
ALTER TABLE "versions" RENAME CONSTRAINT "video_versions_ws_id_key" TO "versions_ws_id_key";
--> statement-breakpoint
ALTER TABLE "versions" RENAME CONSTRAINT "video_versions_workspace_id_workspaces_id_fk" TO "versions_workspace_id_workspaces_id_fk";
--> statement-breakpoint
ALTER TABLE "versions" RENAME CONSTRAINT "video_versions_asset_id_video_assets_id_fk" TO "versions_deliverable_id_deliverables_id_fk";
--> statement-breakpoint
ALTER TABLE "versions" RENAME CONSTRAINT "video_versions_ws_asset_fk" TO "versions_ws_deliverable_fk";
--> statement-breakpoint
ALTER INDEX "video_versions_asset_version_uidx" RENAME TO "versions_deliverable_version_uidx";
--> statement-breakpoint

-- 5. upload_reservations: keyed by its upload session; the deliverable and version are
--    unknown until completion.
ALTER TABLE "upload_reservations" RENAME COLUMN "asset_id" TO "deliverable_id";
--> statement-breakpoint
ALTER TABLE "upload_reservations" ALTER COLUMN "deliverable_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "upload_reservations" ALTER COLUMN "version_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "upload_reservations" RENAME CONSTRAINT "upload_reservations_asset_id_video_assets_id_fk" TO "upload_reservations_deliverable_id_deliverables_id_fk";
--> statement-breakpoint
ALTER TABLE "upload_reservations" RENAME CONSTRAINT "upload_reservations_version_id_video_versions_id_fk" TO "upload_reservations_version_id_versions_id_fk";
--> statement-breakpoint
ALTER TABLE "upload_reservations" RENAME CONSTRAINT "upload_reservations_ws_asset_fk" TO "upload_reservations_ws_deliverable_fk";
--> statement-breakpoint

-- 6. video_comments -> comments.
ALTER TABLE "video_comments" RENAME TO "comments";
--> statement-breakpoint
-- Guest comments need a guest identity, which has no source here (old rows carry only
-- a name and email, not a share link). Stop rather than delete them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "comments" WHERE "author_user_id" IS NULL AND "guest_identity_id" IS NULL) THEN
    RAISE EXCEPTION 'A4.2: comments without a user author or guest identity exist; map or remove them before migrating';
  END IF;
END $$;
--> statement-breakpoint
-- D9: the command sets the audience, so there is no default.
ALTER TABLE "comments" RENAME COLUMN "visibility" TO "audience";
--> statement-breakpoint
ALTER TABLE "comments" ALTER COLUMN "audience" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "plain_text" text;
--> statement-breakpoint
UPDATE "comments" SET "plain_text" = "body";
--> statement-breakpoint
ALTER TABLE "comments" ALTER COLUMN "plain_text" SET NOT NULL;
--> statement-breakpoint
-- Text body -> a one-paragraph TipTap document.
ALTER TABLE "comments" ALTER COLUMN "body" SET DATA TYPE jsonb USING jsonb_build_object(
  'type', 'doc',
  'content', jsonb_build_array(
    CASE WHEN "body" = '' THEN jsonb_build_object('type', 'paragraph')
    ELSE jsonb_build_object('type', 'paragraph', 'content',
      jsonb_build_array(jsonb_build_object('type', 'text', 'text', "body")))
    END));
--> statement-breakpoint
-- §7.4: frame = round(timestamp_ms / 1000 * fps); the stored frame_number when fps is unknown.
UPDATE "comments" SET "frame" = CASE
    WHEN "versions"."fps_num" IS NOT NULL AND "versions"."fps_den" > 0
      THEN round("comments"."timestamp_ms" / 1000.0 * "versions"."fps_num" / "versions"."fps_den")::integer
    ELSE "comments"."frame_number" END
FROM "versions"
WHERE "comments"."frame" IS NULL AND "versions"."id" = "comments"."version_id";
--> statement-breakpoint
ALTER TABLE "comments" DROP COLUMN "guest_name";
--> statement-breakpoint
ALTER TABLE "comments" DROP COLUMN "guest_email";
--> statement-breakpoint
ALTER TABLE "comments" DROP COLUMN "timestamp_ms";
--> statement-breakpoint
ALTER TABLE "comments" DROP COLUMN "frame_number";
--> statement-breakpoint
ALTER INDEX "video_comments_pkey" RENAME TO "comments_pkey";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_ws_id_key" TO "comments_ws_id_key";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_ws_version_id_id_key" TO "comments_ws_version_id_id_key";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_workspace_id_workspaces_id_fk" TO "comments_workspace_id_workspaces_id_fk";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_version_id_video_versions_id_fk" TO "comments_version_id_versions_id_fk";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_author_user_id_users_id_fk" TO "comments_author_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_ws_version_fk" TO "comments_ws_version_fk";
--> statement-breakpoint
ALTER TABLE "comments" RENAME CONSTRAINT "video_comments_ws_parent_fk" TO "comments_ws_parent_fk";
--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_one_author" CHECK (("comments"."author_user_id" IS NULL) <> ("comments"."guest_identity_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_audience_check" CHECK ("comments"."audience" IN ('internal', 'client'));
--> statement-breakpoint
CREATE INDEX "comments_workspace_version_frame_idx" ON "comments" USING btree ("workspace_id","version_id","frame");
--> statement-breakpoint
ALTER TABLE "video_annotations" RENAME CONSTRAINT "video_annotations_version_id_video_versions_id_fk" TO "video_annotations_version_id_versions_id_fk";
--> statement-breakpoint
ALTER TABLE "video_annotations" RENAME CONSTRAINT "video_annotations_comment_id_video_comments_id_fk" TO "video_annotations_comment_id_comments_id_fk";
--> statement-breakpoint

-- versions columns replaced above (the comment frames needed fps first).
ALTER TABLE "versions" DROP COLUMN "duration_ms";
--> statement-breakpoint
ALTER TABLE "versions" DROP COLUMN "fps";
--> statement-breakpoint
ALTER TABLE "versions" DROP COLUMN "transcode_status";
--> statement-breakpoint
CREATE INDEX "versions_workspace_processing_idx" ON "versions" USING btree ("workspace_id","processing_status");
--> statement-breakpoint

-- 7. share_links: typed scope columns instead of a polymorphic scope (answer 9).
ALTER TABLE "share_links" RENAME COLUMN "asset_id" TO "deliverable_id";
--> statement-breakpoint
ALTER TABLE "share_links" ADD COLUMN "scope_type" text;
--> statement-breakpoint
-- video -> deliverable; folder with a name -> folder; folder without one covered the whole project.
UPDATE "share_links" SET
  "scope_type" = CASE WHEN "scope" = 'video' THEN 'deliverable'
                      WHEN "folder_name" IS NULL THEN 'project'
                      ELSE 'folder' END,
  "folder_name" = CASE WHEN "scope" = 'video' THEN NULL ELSE "folder_name" END;
--> statement-breakpoint
UPDATE "share_links" SET "status" = 'revoked' WHERE "revoked_at" IS NOT NULL AND "status" = 'active';
--> statement-breakpoint
ALTER TABLE "share_links" ALTER COLUMN "scope_type" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "share_links" DROP COLUMN "scope";
--> statement-breakpoint
ALTER TABLE "share_links" RENAME CONSTRAINT "share_links_asset_id_video_assets_id_fk" TO "share_links_deliverable_id_deliverables_id_fk";
--> statement-breakpoint
ALTER TABLE "share_links" RENAME CONSTRAINT "share_links_ws_asset_fk" TO "share_links_ws_deliverable_fk";
--> statement-breakpoint
ALTER INDEX "share_links_workspace_asset_idx" RENAME TO "share_links_workspace_deliverable_idx";
--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_type_check" CHECK ("share_links"."scope_type" IN ('deliverable', 'folder', 'project'));
--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_scope_check" CHECK (CASE "share_links"."scope_type"
        WHEN 'deliverable' THEN "share_links"."deliverable_id" IS NOT NULL AND "share_links"."folder_name" IS NULL
        WHEN 'folder' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NOT NULL AND "share_links"."deliverable_id" IS NULL
        WHEN 'project' THEN "share_links"."project_id" IS NOT NULL AND "share_links"."folder_name" IS NULL AND "share_links"."deliverable_id" IS NULL
        ELSE false END);
--> statement-breakpoint

-- 8. tasks.position: integer -> fractional-indexing key (answer 17: storage only).
--    Keys compare by byte, hence COLLATE "C". The order each kanban column (workspace,
--    status; all projects) displayed is kept: the nth task gets the nth integer key
--    (a0..az, then b00..bzz, then c000...), as generateNKeysBetween(null, null, n) does.
ALTER TABLE "tasks" ALTER COLUMN "position" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "position" SET DATA TYPE text COLLATE "C" USING "position"::text;
--> statement-breakpoint
WITH "ranked" AS (
  SELECT "id", (row_number() OVER (
      PARTITION BY "workspace_id", "status_id"
      ORDER BY "position"::integer, "updated_at" DESC, "id") - 1)::integer AS "n"
  FROM "tasks"
), "digits" AS (
  SELECT '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'::text AS "d"
)
-- Each head starts again at zero: a0..az (62 keys), b00..bzz (3844), then c000...
UPDATE "tasks" SET "position" = CASE
    WHEN "ranked"."n" < 62 THEN 'a' || substr("digits"."d", "ranked"."n" + 1, 1)
    WHEN "ranked"."n" < 3906 THEN 'b' || substr("digits"."d", ("ranked"."n" - 62) / 62 + 1, 1)
      || substr("digits"."d", ("ranked"."n" - 62) % 62 + 1, 1)
    ELSE 'c' || substr("digits"."d", ("ranked"."n" - 3906) / 3844 + 1, 1)
      || substr("digits"."d", (("ranked"."n" - 3906) / 62) % 62 + 1, 1)
      || substr("digits"."d", ("ranked"."n" - 3906) % 62 + 1, 1)
  END
FROM "ranked", "digits"
WHERE "ranked"."id" = "tasks"."id";
--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "position" SET DEFAULT 'a0';
--> statement-breakpoint

-- 9. D6 rate modes: per_approved_clip -> per_deliverable, per_approved_task -> per_task.
ALTER TABLE "editor_compensation_profiles" ALTER COLUMN "rate_mode" SET DEFAULT 'per_deliverable';
--> statement-breakpoint
UPDATE "editor_compensation_profiles" SET "rate_mode" = CASE "rate_mode"
    WHEN 'per_approved_clip' THEN 'per_deliverable'
    WHEN 'per_approved_task' THEN 'per_task'
    ELSE "rate_mode" END;
--> statement-breakpoint
ALTER TABLE "editor_compensation_profiles" ADD CONSTRAINT "editor_comp_profiles_rate_mode_check" CHECK ("editor_compensation_profiles"."rate_mode" IN ('per_deliverable', 'per_task', 'fixed_project'));
--> statement-breakpoint

-- 10. Ledger: the mode an automatic earning accrued under, and one partial unique per
--     mode (§6.7). Existing task earnings were per-task accruals.
ALTER TABLE "editor_ledger_entries" ADD COLUMN "accrual_mode" text;
--> statement-breakpoint
UPDATE "editor_ledger_entries" SET "accrual_mode" = 'per_task'
WHERE "entry_type" = 'earning' AND "task_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_accrual_mode_check" CHECK ("editor_ledger_entries"."accrual_mode" IN ('per_deliverable', 'per_task', 'fixed_project'));
--> statement-breakpoint
DROP INDEX "editor_ledger_earning_task_uidx";
--> statement-breakpoint
CREATE UNIQUE INDEX "editor_ledger_earning_deliverable_uidx" ON "editor_ledger_entries" USING btree ("workspace_id","deliverable_id") WHERE "editor_ledger_entries"."entry_type" = 'earning' AND "editor_ledger_entries"."accrual_mode" = 'per_deliverable';
--> statement-breakpoint
CREATE UNIQUE INDEX "editor_ledger_earning_task_uidx" ON "editor_ledger_entries" USING btree ("workspace_id","task_id","editor_user_id") WHERE "editor_ledger_entries"."entry_type" = 'earning' AND "editor_ledger_entries"."accrual_mode" = 'per_task';
--> statement-breakpoint

-- 11. notifications: read_at alone marks a notification read.
UPDATE "notifications" SET "read_at" = now() WHERE "is_read" AND "read_at" IS NULL;
--> statement-breakpoint
DROP INDEX "notifications_ws_user_read_idx";
--> statement-breakpoint
ALTER TABLE "notifications" DROP COLUMN "is_read";
--> statement-breakpoint
CREATE INDEX "notifications_ws_user_read_idx" ON "notifications" USING btree ("workspace_id","user_id","read_at","created_at");
