CREATE TABLE "service_resources" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"name" text NOT NULL,
	"service_account_id" text NOT NULL,
	"service_id" text NOT NULL,
	"options" jsonb NOT NULL,
	"status" text NOT NULL,
	"location" jsonb,
	"outputs" jsonb,
	"error" text,
	"operation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_resources_status" CHECK ("status" in ('creating', 'ready', 'failed', 'detached', 'deleting')),
	CONSTRAINT "service_resources_ready_is_made" CHECK (not status in ('ready') or ("location" is not null and "outputs" is not null)),
	CONSTRAINT "service_resources_detached_is_located" CHECK (not status in ('detached') or "location" is not null),
	CONSTRAINT "service_resources_failed_has_error" CHECK (not status in ('failed') or "error" is not null),
	CONSTRAINT "service_resources_outputs_once_made" CHECK ("outputs" is null or status in ('ready', 'detached', 'deleting'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "service_resources_one_attached_per_name" ON "service_resources" ("sandbox_id","name") WHERE status not in ('detached', 'deleting');--> statement-breakpoint
CREATE INDEX "service_resources_service_account_id_index" ON "service_resources" ("service_account_id");--> statement-breakpoint
ALTER TABLE "service_resources" ADD CONSTRAINT "service_resources_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "service_resources" ADD CONSTRAINT "service_resources_sandbox_id_sandboxes_id_fkey" FOREIGN KEY ("sandbox_id") REFERENCES "sandboxes"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "service_resources" ADD CONSTRAINT "service_resources_service_account_id_service_accounts_id_fkey" FOREIGN KEY ("service_account_id") REFERENCES "service_accounts"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "service_resources" ADD CONSTRAINT "service_resources_service_id_services_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id");