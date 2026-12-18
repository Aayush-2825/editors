-- A9.1: one pending invitation per address per workspace.
-- Older duplicate pending rows are canceled first (a status update; no row is deleted)
-- and the newest of each address stays pending. The count is reported as a NOTICE.
DO $$
DECLARE
  canceled_count integer;
BEGIN
  WITH ranked AS (
    SELECT "id",
           row_number() OVER (
             PARTITION BY "workspace_id", lower("email")
             ORDER BY "created_at" DESC, "id" DESC
           ) AS rn
    FROM "invitations"
    WHERE "status" = 'pending'
  ),
  canceled AS (
    UPDATE "invitations" i
    SET "status" = 'canceled'
    FROM ranked r
    WHERE i."id" = r."id" AND r.rn > 1
    RETURNING i."id"
  )
  SELECT count(*) INTO canceled_count FROM canceled;
  RAISE NOTICE '0019: canceled % older duplicate pending invitation(s)', canceled_count;
END
$$;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_pending_workspace_email_uidx" ON "invitations" USING btree ("workspace_id",lower("email")) WHERE "invitations"."status" = 'pending';
