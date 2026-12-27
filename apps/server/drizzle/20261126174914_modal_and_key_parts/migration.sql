ALTER TABLE "providers" ADD COLUMN "key_parts" text[] DEFAULT '{"API key"}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "providers" ADD CONSTRAINT "providers_key_parts" CHECK (cardinality("key_parts") >= 1);--> statement-breakpoint
ALTER TABLE "providers" DROP CONSTRAINT "providers_id", ADD CONSTRAINT "providers_id" CHECK ("id" in ('e2b', 'boat', 'daytona', 'modal'));--> statement-breakpoint
INSERT INTO "providers" ("id", "name", "self_hostable", "key_parts") VALUES ('modal', 'Modal', false, '{"Token ID","Token secret"}');