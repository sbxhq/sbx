ALTER TABLE "events" RENAME TO "sandbox_events";--> statement-breakpoint
ALTER TABLE "sandbox_events" RENAME CONSTRAINT "events_type" TO "sandbox_events_type";--> statement-breakpoint
ALTER INDEX "events_sandbox_id_created_at_index" RENAME TO "sandbox_events_sandbox_id_created_at_index";--> statement-breakpoint
ALTER INDEX "events_organization_id_created_at_index" RENAME TO "sandbox_events_organization_id_created_at_index";