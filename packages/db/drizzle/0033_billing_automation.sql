CREATE TABLE "billing_document_counters" (
	"series" text NOT NULL,
	"year" integer NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "billing_document_counters_series_year_pk" PRIMARY KEY("series","year"),
	CONSTRAINT "billing_document_counters_series_check" CHECK ("billing_document_counters"."series" IN ('INV', 'RCT')),
	CONSTRAINT "billing_document_counters_number_check" CHECK ("billing_document_counters"."last_number" >= 0)
);
--> statement-breakpoint
CREATE TABLE "billing_payment_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_id" text,
	"external_payment_id" text,
	"status" text DEFAULT 'creating' NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"url" text,
	"expires_at" timestamp with time zone,
	"failure_code" text,
	"provider_paid_seen_at" timestamp with time zone,
	"outcome" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_id" text,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_payment_attempts_amount_check" CHECK ("billing_payment_attempts"."amount_cents" >= 0),
	CONSTRAINT "billing_payment_attempts_provider_check" CHECK ("billing_payment_attempts"."provider" IN ('stripe', 'razorpay')),
	CONSTRAINT "billing_payment_attempts_status_check" CHECK ("billing_payment_attempts"."status" IN ('creating', 'open', 'succeeded', 'expired', 'abandoned')),
	CONSTRAINT "billing_payment_attempts_outcome_check" CHECK ("billing_payment_attempts"."outcome" IN ('applied', 'duplicate', 'mismatch', 'recorded')),
	CONSTRAINT "billing_payment_attempts_currency_check" CHECK ("billing_payment_attempts"."currency" IN ('USD', 'INR')),
	CONSTRAINT "billing_payment_attempts_open_check" CHECK ("billing_payment_attempts"."status" <> 'open' OR ("billing_payment_attempts"."external_id" IS NOT NULL AND "billing_payment_attempts"."url" IS NOT NULL AND "billing_payment_attempts"."expires_at" IS NOT NULL)),
	CONSTRAINT "billing_payment_attempts_note_check" CHECK (char_length("billing_payment_attempts"."resolution_note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "billing_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"number" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller" jsonb NOT NULL,
	"buyer" jsonb NOT NULL,
	CONSTRAINT "billing_receipts_number_check" CHECK (char_length("billing_receipts"."number") <= 16)
);
--> statement-breakpoint
CREATE TABLE "workspace_billing_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"automatic" boolean DEFAULT false NOT NULL,
	"period_day" integer,
	"next_period_start" date,
	"tax_rate_bp" integer DEFAULT 0 NOT NULL,
	"legal_name" text DEFAULT '' NOT NULL,
	"address" text DEFAULT '' NOT NULL,
	"country" text DEFAULT '' NOT NULL,
	"tax_number" text DEFAULT '' NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_billing_profiles_day_check" CHECK ("workspace_billing_profiles"."period_day" BETWEEN 1 AND 28),
	CONSTRAINT "workspace_billing_profiles_automatic_check" CHECK (NOT "workspace_billing_profiles"."automatic" OR ("workspace_billing_profiles"."period_day" IS NOT NULL AND "workspace_billing_profiles"."next_period_start" IS NOT NULL)),
	CONSTRAINT "workspace_billing_profiles_tax_check" CHECK ("workspace_billing_profiles"."tax_rate_bp" BETWEEN 0 AND 5000),
	CONSTRAINT "workspace_billing_profiles_name_check" CHECK (char_length("workspace_billing_profiles"."legal_name") <= 160),
	CONSTRAINT "workspace_billing_profiles_address_check" CHECK (char_length("workspace_billing_profiles"."address") <= 500),
	CONSTRAINT "workspace_billing_profiles_country_check" CHECK (char_length("workspace_billing_profiles"."country") <= 2),
	CONSTRAINT "workspace_billing_profiles_tax_number_check" CHECK (char_length("workspace_billing_profiles"."tax_number") <= 40)
);
--> statement-breakpoint
CREATE TABLE "workspace_invoice_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"quantity" bigint DEFAULT 1 NOT NULL,
	"amount_cents" integer NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "workspace_invoice_lines_amount_check" CHECK ("workspace_invoice_lines"."amount_cents" >= 0),
	CONSTRAINT "workspace_invoice_lines_kind_check" CHECK ("workspace_invoice_lines"."kind" IN ('plan', 'overage', 'seats', 'storage', 'setup', 'manual', 'tax')),
	CONSTRAINT "workspace_invoice_lines_description_check" CHECK (char_length("workspace_invoice_lines"."description") <= 200)
);
--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_ws_id_key" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ADD COLUMN "attempt_id" text;--> statement-breakpoint
ALTER TABLE "storage_usage_snapshots" ADD COLUMN "quota_bytes" bigint;--> statement-breakpoint
ALTER TABLE "storage_usage_snapshots" ADD COLUMN "overage_enabled" boolean;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "kind" text DEFAULT 'plan' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "period_start" date;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "period_end" date;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "tax_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_payment_attempts" ADD CONSTRAINT "billing_payment_attempts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payment_attempts" ADD CONSTRAINT "billing_payment_attempts_resolved_by_id_users_id_fk" FOREIGN KEY ("resolved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_payment_attempts" ADD CONSTRAINT "billing_payment_attempts_ws_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."workspace_invoices"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_receipts" ADD CONSTRAINT "billing_receipts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_receipts" ADD CONSTRAINT "billing_receipts_ws_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."workspace_invoices"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_billing_profiles" ADD CONSTRAINT "workspace_billing_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invoice_lines" ADD CONSTRAINT "workspace_invoice_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invoice_lines" ADD CONSTRAINT "workspace_invoice_lines_ws_invoice_fk" FOREIGN KEY ("workspace_id","invoice_id") REFERENCES "public"."workspace_invoices"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payment_attempts_external_uidx" ON "billing_payment_attempts" USING btree ("provider","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payment_attempts_one_live_uidx" ON "billing_payment_attempts" USING btree ("invoice_id") WHERE "billing_payment_attempts"."status" IN ('creating', 'open');--> statement-breakpoint
CREATE INDEX "billing_payment_attempts_invoice_idx" ON "billing_payment_attempts" USING btree ("workspace_id","invoice_id");--> statement-breakpoint
CREATE INDEX "billing_payment_attempts_payment_idx" ON "billing_payment_attempts" USING btree ("provider","external_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_receipts_invoice_uidx" ON "billing_receipts" USING btree ("invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_receipts_number_uidx" ON "billing_receipts" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_billing_profiles_ws_uidx" ON "workspace_billing_profiles" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invoice_lines_position_uidx" ON "workspace_invoice_lines" USING btree ("invoice_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invoices_number_uidx" ON "workspace_invoices" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invoices_period_uidx" ON "workspace_invoices" USING btree ("workspace_id","kind","period_start") WHERE "workspace_invoices"."period_start" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ADD CONSTRAINT "billing_webhook_events_outcome_check" CHECK (char_length("billing_webhook_events"."outcome") <= 40);--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_kind_check" CHECK ("workspace_invoices"."kind" IN ('plan', 'storage', 'setup'));--> statement-breakpoint
-- Old invoices: a storage purchase is told by its GB, everything else was for the plan.
UPDATE "workspace_invoices" SET "kind" = 'storage' WHERE "storage_gb" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_storage_kind_check" CHECK (("workspace_invoices"."kind" = 'storage') = ("workspace_invoices"."storage_gb" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_period_check" CHECK (("workspace_invoices"."period_start" IS NULL) = ("workspace_invoices"."period_end" IS NULL) AND ("workspace_invoices"."period_end" IS NULL OR "workspace_invoices"."period_end" >= "workspace_invoices"."period_start"));--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_number_check" CHECK (char_length("workspace_invoices"."number") <= 16);--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_tax_check" CHECK ("workspace_invoices"."tax_cents" >= 0);--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_currency_check" CHECK ("workspace_invoices"."currency" IN ('USD', 'INR'));