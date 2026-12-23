ALTER TABLE "workspace_invoices" ADD COLUMN "grace_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "voided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "void_reason" text;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "payment_method" text;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "payment_reference" text;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD COLUMN "recorded_by_id" text;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_recorded_by_id_users_id_fk" FOREIGN KEY ("recorded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_grace_check" CHECK ("workspace_invoices"."grace_until" IS NULL OR "workspace_invoices"."grace_until" > "workspace_invoices"."due_at");--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_voided_check" CHECK ("workspace_invoices"."status" <> 'void' OR "workspace_invoices"."voided_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_void_reason_check" CHECK (char_length("workspace_invoices"."void_reason") <= 500);--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_payment_method_check" CHECK ("workspace_invoices"."payment_method" IN ('provider', 'bank_transfer', 'cash', 'other'));--> statement-breakpoint
ALTER TABLE "workspace_invoices" ADD CONSTRAINT "workspace_invoices_payment_reference_check" CHECK (char_length("workspace_invoices"."payment_reference") <= 160);