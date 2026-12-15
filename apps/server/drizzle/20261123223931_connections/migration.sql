CREATE TABLE "connections" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"api_url" text,
	"key_status" text DEFAULT 'unchecked' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connections_one_per_organization_and_provider" UNIQUE("organization_id","provider_id"),
	CONSTRAINT "connections_key_status" CHECK ("key_status" in ('unchecked', 'accepted', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "providers" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"self_hostable" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_id" CHECK ("id" in ('e2b', 'boat'))
);
--> statement-breakpoint
INSERT INTO "providers" ("id", "name", "self_hostable") VALUES ('e2b', 'E2B', true), ('boat', 'Boat', false);--> statement-breakpoint
DO $$ BEGIN
	IF EXISTS (SELECT 1 FROM "sandboxes") THEN
		RAISE EXCEPTION 'Delete every sandbox before this migration: a sandbox now points at its organization''s connection, and existing ones are not moved over.';
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_created_by_users_id_fkey";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_provider_sandbox_when_it_must_exist";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_runtime_provider";--> statement-breakpoint
ALTER TABLE "sandboxes" ADD COLUMN "connection_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" ADD COLUMN "created_by_user_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "sandboxes" DROP COLUMN "created_by";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP COLUMN "provider_sandbox_id";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP COLUMN "runtime_provider";--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_provider_id_providers_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id");--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id");--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_external_id_when_it_must_exist" CHECK ("external_id" is not null or "state" not in ('running', 'paused', 'pausing', 'resuming', 'updating'));