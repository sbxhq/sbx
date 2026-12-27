ALTER TABLE "dead_letters" ADD COLUMN "service_account_id" text;--> statement-breakpoint
ALTER TABLE "dead_letters" ADD COLUMN "location" jsonb;--> statement-breakpoint
ALTER TABLE "dead_letters" ADD COLUMN "resource_name" text;--> statement-breakpoint
ALTER TABLE "dead_letters" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "dead_letters" ALTER COLUMN "external_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_service_account_id_service_accounts_id_fkey" FOREIGN KEY ("service_account_id") REFERENCES "service_accounts"("id");--> statement-breakpoint
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_target" CHECK (("action" = 'destroy_provider_sandbox' and "connection_id" is not null and "service_account_id" is null and "external_id" is not null) or ("action" = 'delete_service_resource' and "service_account_id" is not null and "connection_id" is null and "location" is not null and "resource_name" is not null));--> statement-breakpoint
ALTER TABLE "dead_letters" DROP CONSTRAINT "dead_letters_action", ADD CONSTRAINT "dead_letters_action" CHECK ("action" in ('destroy_provider_sandbox', 'delete_service_resource'));