ALTER TABLE "events" RENAME COLUMN "kind" TO "type";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_slug_key";--> statement-breakpoint
DROP INDEX "sandboxes_organization_id_name_index";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP COLUMN "name";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP COLUMN "slug";--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_type" CHECK ("type" in ('create', 'pause', 'resume', 'restart', 'delete', 'update_environment', 'provisioned', 'succeeded', 'failed', 'provider_missing', 'application_changed'));