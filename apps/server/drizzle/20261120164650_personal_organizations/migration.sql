ALTER TABLE "organizations" ADD COLUMN "personal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_active_organization_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_last_active_organization_id_organizations_id_fkey" FOREIGN KEY ("last_active_organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL;