CREATE TABLE "service_accounts" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"service_id" text NOT NULL,
	"settings" jsonb NOT NULL,
	"base_url" text,
	"key_status" text DEFAULT 'unchecked' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_accounts_one_per_organization_and_service" UNIQUE("organization_id","service_id"),
	CONSTRAINT "service_accounts_key_status" CHECK ("key_status" in ('unchecked', 'accepted', 'rejected')),
	CONSTRAINT "service_accounts_settings" CHECK (jsonb_typeof("settings") = 'object')
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" text PRIMARY KEY,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"key_parts" text[] DEFAULT '{"API key"}'::text[] NOT NULL,
	"account_settings" jsonb DEFAULT '[]' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "services_id" CHECK ("id" in ('neon')),
	CONSTRAINT "services_key_parts" CHECK (cardinality("key_parts") >= 1),
	CONSTRAINT "services_account_settings" CHECK (jsonb_typeof("account_settings") = 'array')
);
--> statement-breakpoint
ALTER TABLE "service_accounts" ADD CONSTRAINT "service_accounts_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "service_accounts" ADD CONSTRAINT "service_accounts_service_id_services_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id");--> statement-breakpoint
INSERT INTO "services" ("id", "name", "key_parts", "account_settings") VALUES ('neon', 'Neon', '{"API key"}', '[{"name":"project","label":"Project","choices":"listed"}]'::jsonb);