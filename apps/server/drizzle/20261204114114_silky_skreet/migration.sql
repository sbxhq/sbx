ALTER TABLE "repositories" ADD COLUMN "github_id" bigint;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "github_installation_id" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "repositories_one_per_organization_by_github_id" ON "repositories" ("organization_id","github_id");