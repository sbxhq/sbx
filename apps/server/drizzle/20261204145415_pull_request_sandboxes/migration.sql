ALTER TABLE "sandboxes" ADD COLUMN "pull_request_number" integer;--> statement-breakpoint
ALTER TABLE "sandboxes" ADD COLUMN "pull_request_head" text;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "pull_request_sandboxes" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "created_by_user_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sandboxes_one_per_pull_request" ON "sandboxes" ("repository_id","pull_request_number");--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_created_by_someone_unless_a_pull_request" CHECK ("created_by_user_id" is not null or "pull_request_number" is not null);--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_pull_request_sandboxes" CHECK ("pull_request_sandboxes" in ('off', 'all', 'labelled'));