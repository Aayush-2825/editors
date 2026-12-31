ALTER TABLE "canvas_publications" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "review_requests" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "canvas_publications" ADD CONSTRAINT "canvas_publications_ws_client_fk" FOREIGN KEY ("workspace_id","client_id") REFERENCES "public"."clients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_requests" ADD CONSTRAINT "rr_ws_client_fk" FOREIGN KEY ("workspace_id","client_id") REFERENCES "public"."clients"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Raw SQL from here: what drizzle-kit cannot write. Which company a project was of before a move
-- is not recorded, so a row from before one can be given the later company.
-- A request a client was asked about is that client's company's.
UPDATE "review_requests" AS r SET "client_id" = seated."client_id"
  FROM (
    SELECT s."workspace_id", s."request_id", min(m."client_id") AS "client_id"
    FROM "review_request_reviewers" s
    JOIN "workspace_members" m ON m."workspace_id" = s."workspace_id" AND m."user_id" = s."user_id" AND m."role" = 'client_reviewer'
    GROUP BY s."workspace_id", s."request_id"
  ) AS seated
  WHERE seated."workspace_id" = r."workspace_id" AND seated."request_id" = r."id";--> statement-breakpoint
-- Any other's: the company the project is of now.
UPDATE "review_requests" AS r SET "client_id" = p."client_id" FROM "projects" AS p
  WHERE p."workspace_id" = r."workspace_id" AND p."id" = r."project_id" AND r."client_id" IS NULL;--> statement-breakpoint
UPDATE "canvas_publications" AS c SET "client_id" = p."client_id" FROM "projects" AS p
  WHERE p."workspace_id" = c."workspace_id" AND p."id" = c."project_id";
