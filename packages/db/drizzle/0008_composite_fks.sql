-- Composite tenant foreign keys (ARCHITECTURE §5.3, §7.2b): a row can only point at a
-- parent in its own workspace. The single-column keys stay; each composite key
-- repeats their ON DELETE action. `SET NULL (column)` (PostgreSQL 15+) clears the
-- reference and leaves workspace_id in place.
ALTER TABLE "clients" ADD CONSTRAINT "clients_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "workflow_statuses" ADD CONSTRAINT "workflow_statuses_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "custom_field_definitions" ADD CONSTRAINT "custom_field_definitions_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "video_assets_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "video_versions" ADD CONSTRAINT "video_versions_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "video_comments" ADD CONSTRAINT "video_comments_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "studio_guides" ADD CONSTRAINT "studio_guides_ws_id_key" UNIQUE ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "video_comments" ADD CONSTRAINT "video_comments_ws_version_id_id_key" UNIQUE ("workspace_id", "version_id", "id");
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_ws_channel_id_id_key" UNIQUE ("workspace_id", "channel_id", "id");
--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_ws_client_fk" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients" ("workspace_id", "id") ON DELETE SET NULL ("client_id");
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_ws_client_fk" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients" ("workspace_id", "id") ON DELETE SET NULL ("client_id");
--> statement-breakpoint
ALTER TABLE "client_project_access" ADD CONSTRAINT "client_project_access_ws_client_fk" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "client_project_access" ADD CONSTRAINT "client_project_access_ws_member_fk" FOREIGN KEY ("workspace_id", "member_id") REFERENCES "workspace_members" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "client_project_access" ADD CONSTRAINT "client_project_access_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_ws_client_fk" FOREIGN KEY ("workspace_id", "client_id") REFERENCES "clients" ("workspace_id", "id") ON DELETE SET NULL ("client_id");
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_ws_status_fk" FOREIGN KEY ("workspace_id", "status_id") REFERENCES "workflow_statuses" ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_ws_task_fk" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "tasks" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "custom_field_values" ADD CONSTRAINT "custom_field_values_ws_field_definition_fk" FOREIGN KEY ("workspace_id", "field_definition_id") REFERENCES "custom_field_definitions" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "project_folders" ADD CONSTRAINT "project_folders_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "project_member_assignments" ADD CONSTRAINT "project_member_assignments_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "project_member_assignments" ADD CONSTRAINT "project_member_assignments_ws_member_fk" FOREIGN KEY ("workspace_id", "member_id") REFERENCES "workspace_members" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "video_assets_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_assets" ADD CONSTRAINT "video_assets_ws_task_fk" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "tasks" ("workspace_id", "id") ON DELETE SET NULL ("task_id");
--> statement-breakpoint
ALTER TABLE "video_versions" ADD CONSTRAINT "video_versions_ws_asset_fk" FOREIGN KEY ("workspace_id", "asset_id") REFERENCES "video_assets" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "upload_reservations" ADD CONSTRAINT "upload_reservations_ws_asset_fk" FOREIGN KEY ("workspace_id", "asset_id") REFERENCES "video_assets" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "upload_reservations" ADD CONSTRAINT "upload_reservations_ws_version_fk" FOREIGN KEY ("workspace_id", "version_id") REFERENCES "video_versions" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD CONSTRAINT "video_comments_ws_version_fk" FOREIGN KEY ("workspace_id", "version_id") REFERENCES "video_versions" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_annotations" ADD CONSTRAINT "video_annotations_ws_version_fk" FOREIGN KEY ("workspace_id", "version_id") REFERENCES "video_versions" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_annotations" ADD CONSTRAINT "video_annotations_ws_comment_fk" FOREIGN KEY ("workspace_id", "comment_id") REFERENCES "video_comments" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_approvals" ADD CONSTRAINT "video_approvals_ws_version_fk" FOREIGN KEY ("workspace_id", "version_id") REFERENCES "video_versions" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_approvals" ADD CONSTRAINT "video_approvals_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_ws_asset_fk" FOREIGN KEY ("workspace_id", "asset_id") REFERENCES "video_assets" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE SET NULL ("project_id");
--> statement-breakpoint
ALTER TABLE "editor_ledger_entries" ADD CONSTRAINT "editor_ledger_entries_ws_task_fk" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "tasks" ("workspace_id", "id") ON DELETE SET NULL ("task_id");
--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "channel_members" ADD CONSTRAINT "channel_members_ws_channel_fk" FOREIGN KEY ("workspace_id", "channel_id") REFERENCES "channels" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_ws_channel_fk" FOREIGN KEY ("workspace_id", "channel_id") REFERENCES "channels" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_ws_message_fk" FOREIGN KEY ("workspace_id", "message_id") REFERENCES "messages" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_ws_project_fk" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE SET NULL ("project_id");
--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_ws_converted_project_fk" FOREIGN KEY ("workspace_id", "converted_project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE SET NULL ("converted_project_id");
--> statement-breakpoint
ALTER TABLE "script_versions" ADD CONSTRAINT "script_versions_ws_script_fk" FOREIGN KEY ("workspace_id", "script_id") REFERENCES "scripts" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "script_comments" ADD CONSTRAINT "script_comments_ws_script_fk" FOREIGN KEY ("workspace_id", "script_id") REFERENCES "scripts" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "script_approvals" ADD CONSTRAINT "script_approvals_ws_script_fk" FOREIGN KEY ("workspace_id", "script_id") REFERENCES "scripts" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "script_approvals" ADD CONSTRAINT "script_approvals_ws_version_fk" FOREIGN KEY ("workspace_id", "version_id") REFERENCES "script_versions" ("workspace_id", "id") ON DELETE SET NULL ("version_id");
--> statement-breakpoint
ALTER TABLE "guide_reads" ADD CONSTRAINT "guide_reads_ws_guide_fk" FOREIGN KEY ("workspace_id", "guide_id") REFERENCES "studio_guides" ("workspace_id", "id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "video_comments" ADD CONSTRAINT "video_comments_ws_parent_fk" FOREIGN KEY ("workspace_id", "version_id", "parent_id") REFERENCES "video_comments" ("workspace_id", "version_id", "id");
--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_ws_thread_parent_fk" FOREIGN KEY ("workspace_id", "channel_id", "thread_parent_id") REFERENCES "messages" ("workspace_id", "channel_id", "id");
