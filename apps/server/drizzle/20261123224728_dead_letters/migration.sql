CREATE TABLE "dead_letters" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"operation_id" text NOT NULL,
	"external_id" text NOT NULL,
	"action" text NOT NULL,
	"error" text NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retry_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dead_letters_one_per_operation_and_action" UNIQUE("operation_id","action"),
	CONSTRAINT "dead_letters_action" CHECK ("action" in ('destroy_provider_sandbox'))
);
--> statement-breakpoint
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id");