CREATE TABLE "events" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"kind" text NOT NULL,
	"from_state" text,
	"to_state" text,
	"operation_id" text,
	"revision" integer NOT NULL,
	"actor_user_id" text,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandboxes" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"branch" text NOT NULL,
	"created_by" text NOT NULL,
	"state" text NOT NULL,
	"state_detail" jsonb,
	"application_state" text,
	"operation_id" text,
	"provider_sandbox_id" text,
	"revision" integer NOT NULL,
	"last_active_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sandboxes_state" CHECK ("state" in ('running', 'paused', 'failed', 'creating', 'restarting', 'updating', 'pausing', 'resuming', 'deleting')),
	CONSTRAINT "sandboxes_application_state" CHECK ("application_state" in ('starting', 'healthy', 'unverified', 'stopped', 'failed')),
	CONSTRAINT "sandboxes_operation_only_in_transient_states" CHECK (("operation_id" is not null) = ("state" in ('creating', 'restarting', 'updating', 'pausing', 'resuming', 'deleting'))),
	CONSTRAINT "sandboxes_application_state_only_while_running" CHECK (("application_state" is not null) = ("state" = 'running')),
	CONSTRAINT "sandboxes_provider_sandbox_when_it_must_exist" CHECK ("provider_sandbox_id" is not null or "state" not in ('running', 'paused', 'pausing', 'resuming', 'updating')),
	CONSTRAINT "sandboxes_state_detail_only_when_failed_or_deleting" CHECK (("state_detail" is not null or "state" <> 'failed') and ("state_detail" is null or "state" in ('failed', 'deleting')))
);
--> statement-breakpoint
CREATE INDEX "events_sandbox_id_created_at_index" ON "events" ("sandbox_id","created_at");--> statement-breakpoint
CREATE INDEX "events_organization_id_created_at_index" ON "events" ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sandboxes_organization_id_name_index" ON "sandboxes" ("organization_id","name");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_created_by_users_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id");