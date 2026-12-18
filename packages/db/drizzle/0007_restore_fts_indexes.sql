CREATE INDEX IF NOT EXISTS messages_body_fts_idx ON messages USING gin (to_tsvector('english', body));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS projects_name_fts_idx ON projects USING gin (to_tsvector('english', name || ' ' || coalesce(description, '')));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tasks_title_fts_idx ON tasks USING gin (to_tsvector('english', title || ' ' || coalesce(description, '')));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS video_assets_title_fts_idx ON video_assets USING gin (to_tsvector('english', title));
