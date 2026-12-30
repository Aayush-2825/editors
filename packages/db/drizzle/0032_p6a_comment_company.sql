ALTER TABLE "comments" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_ws_client_fk" FOREIGN KEY ("workspace_id","client_id") REFERENCES "public"."clients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Raw SQL from here: what drizzle-kit cannot write. Only notes on a published version can reach a
-- client; the team's own subjects keep no company.
-- A client's note is their own company's.
UPDATE "comments" AS c SET "client_id" = m."client_id" FROM "workspace_members" AS m
  WHERE num_nonnulls(c."version_id", c."script_version_id", c."storyboard_version_id", c."canvas_publication_id") > 0
    AND m."workspace_id" = c."workspace_id" AND m."user_id" = c."author_user_id" AND m."role" = 'client_reviewer';--> statement-breakpoint
-- Anyone else's: the company the project is of now. Who it was before a move is not recorded.
UPDATE "comments" AS c SET "client_id" = p."client_id"
  FROM (
    SELECT v."workspace_id", v."id" AS "subject_id", d."project_id" FROM "versions" v JOIN "deliverables" d ON d."workspace_id" = v."workspace_id" AND d."id" = v."deliverable_id"
    UNION ALL SELECT "workspace_id", "id", "project_id" FROM "scripts"
    UNION ALL SELECT "workspace_id", "id", "project_id" FROM "storyboards"
    UNION ALL SELECT "workspace_id", "id", "project_id" FROM "canvases"
  ) AS s
  JOIN "projects" p ON p."workspace_id" = s."workspace_id" AND p."id" = s."project_id"
  WHERE num_nonnulls(c."version_id", c."script_version_id", c."storyboard_version_id", c."canvas_publication_id") > 0
    AND c."client_id" IS NULL AND s."workspace_id" = c."workspace_id"
    AND s."subject_id" = coalesce(c."version_id", c."script_id", c."storyboard_id", c."canvas_id");--> statement-breakpoint
-- A reply stays with its thread's company, unless a client wrote it.
UPDATE "comments" AS c SET "client_id" = parent."client_id" FROM "comments" AS parent
  WHERE parent."workspace_id" = c."workspace_id" AND parent."id" = c."parent_id" AND parent."client_id" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "workspace_members" m WHERE m."workspace_id" = c."workspace_id" AND m."user_id" = c."author_user_id" AND m."role" = 'client_reviewer');
