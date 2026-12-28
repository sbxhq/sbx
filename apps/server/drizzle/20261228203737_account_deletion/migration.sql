CREATE TABLE "organization_deletions" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recipes" ALTER COLUMN "updated_by_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "repositories" ALTER COLUMN "added_by_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_deletions" ADD CONSTRAINT "organization_deletions_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_created_by_user_id_users_id_fkey", ADD CONSTRAINT "sandboxes_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "recipes" DROP CONSTRAINT "recipes_updated_by_user_id_users_id_fkey", ADD CONSTRAINT "recipes_updated_by_user_id_users_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "repositories" DROP CONSTRAINT "repositories_added_by_user_id_users_id_fkey", ADD CONSTRAINT "repositories_added_by_user_id_users_id_fkey" FOREIGN KEY ("added_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_created_by_someone_unless_a_pull_request", ADD CONSTRAINT "sandboxes_created_by_someone_unless_a_pull_request" CHECK ("created_by_user_id" is not null or "pull_request_number" is not null or "state" in ('deleting'));