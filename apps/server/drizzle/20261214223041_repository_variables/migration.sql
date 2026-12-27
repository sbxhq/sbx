CREATE TABLE "repository_variables" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_variables_one_per_name" UNIQUE("repository_id","name"),
	CONSTRAINT "repository_variables_type" CHECK ("type" in ('config', 'secret'))
);
--> statement-breakpoint
ALTER TABLE "repository_variables" ADD CONSTRAINT "repository_variables_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "repository_variables" ADD CONSTRAINT "repository_variables_repository_id_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "repository_variables" ADD CONSTRAINT "repository_variables_updated_by_user_id_users_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;