CREATE TABLE "images" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL CONSTRAINT "images_one_per_connection" UNIQUE,
	"status" text NOT NULL,
	"operation_id" text,
	"started_at" timestamp with time zone NOT NULL,
	"error" text,
	"log" text DEFAULT '' NOT NULL,
	"reference" text,
	"built_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "images_status" CHECK ("status" in ('building', 'built', 'failed')),
	CONSTRAINT "images_built" CHECK ("status" <> 'built' or "reference" is not null)
);
--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE;