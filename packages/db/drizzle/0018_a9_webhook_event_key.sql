ALTER TABLE "billing_webhook_events" DROP CONSTRAINT "billing_webhook_events_event_id_unique";--> statement-breakpoint
ALTER TABLE "billing_webhook_events" ADD COLUMN "occurred_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_webhook_events_provider_event_uidx" ON "billing_webhook_events" USING btree ("provider","event_id");