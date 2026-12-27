CREATE TABLE "webhooks" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL UNIQUE,
	"status" text DEFAULT 'not_registered' NOT NULL,
	"operation_id" text,
	"external_id" text,
	"error" text,
	"last_event_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhooks_status" CHECK ("status" in ('not_registered', 'registering', 'registered', 'removing'))
);
--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id");