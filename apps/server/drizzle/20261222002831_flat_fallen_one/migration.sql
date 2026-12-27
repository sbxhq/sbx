ALTER TABLE "connections" ADD COLUMN "is_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "repository_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "branch" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "connections_one_default_per_organization" ON "connections" ("organization_id") WHERE "is_default";--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_branch_with_repository" CHECK (("repository_id" is null) = ("branch" is null));--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_pull_request_with_repository" CHECK ("repository_id" is not null or "pull_request_number" is null);