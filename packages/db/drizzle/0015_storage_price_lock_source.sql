ALTER TABLE "workspace_invoices" ADD COLUMN "storage_gb" integer;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "lock_source" text;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_storage_gb_check" CHECK ("workspace_invoices"."storage_gb" BETWEEN 1 AND 1000);--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_lock_source_check" CHECK ("workspaces"."lock_source" IN ('overdue', 'admin'));--> statement-breakpoint
-- Workspaces already locked: `overdue` when the grace check made the latest lock, else `admin`
-- (a payment must never lift a lock whose origin is unknown).
UPDATE "workspaces" w SET "lock_source" = CASE
  WHEN (
    SELECT a."action" FROM "audit_logs" a
    WHERE a."workspace_id" = w."id" AND a."metadata"->>'nextStatus' = 'read_only'
    ORDER BY a."created_at" DESC LIMIT 1
  ) = 'workspace.grace_read_only' THEN 'overdue'
  ELSE 'admin'
END
WHERE w."status" = 'read_only';
