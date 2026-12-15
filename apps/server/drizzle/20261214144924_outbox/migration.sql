CREATE TABLE "outbox" (
	"id" text PRIMARY KEY,
	"position" bigint GENERATED ALWAYS AS IDENTITY (sequence name "outbox_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"queue" text NOT NULL,
	"deduplication_key" text NOT NULL,
	"instance_id" text NOT NULL CONSTRAINT "outbox_instance" UNIQUE,
	"organization_id" text,
	"payload" jsonb NOT NULL,
	"dead_letter_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_by" text,
	"claim_expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "outbox_delivery" UNIQUE("queue","kind","deduplication_key")
);
--> statement-breakpoint
ALTER TABLE "dead_letters" ADD COLUMN "job_id" text;--> statement-breakpoint
ALTER TABLE "dead_letters" ADD COLUMN "job" jsonb;--> statement-breakpoint
ALTER TABLE "dead_letters" ALTER COLUMN "sandbox_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "dead_letters" ALTER COLUMN "operation_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_one_per_job" UNIQUE("job_id");--> statement-breakpoint
CREATE INDEX "outbox_pending" ON "outbox" ("queue","position") WHERE "completed_at" is null;--> statement-breakpoint
CREATE INDEX "outbox_completed" ON "outbox" ("completed_at") WHERE "completed_at" is not null;--> statement-breakpoint
ALTER TABLE "dead_letters" DROP CONSTRAINT "dead_letters_action", ADD CONSTRAINT "dead_letters_action" CHECK ("action" in ('destroy_provider_sandbox', 'delete_service_resource', 'run_job'));--> statement-breakpoint
ALTER TABLE "dead_letters" DROP CONSTRAINT "dead_letters_target", ADD CONSTRAINT "dead_letters_target" CHECK (("action" = 'destroy_provider_sandbox' and "connection_id" is not null and "service_account_id" is null and "external_id" is not null and "sandbox_id" is not null and "operation_id" is not null) or ("action" = 'delete_service_resource' and "service_account_id" is not null and "connection_id" is null and "location" is not null and "resource_name" is not null and "sandbox_id" is not null and "operation_id" is not null) or ("action" = 'run_job' and "job_id" is not null and "job" is not null and "connection_id" is null and "service_account_id" is null));