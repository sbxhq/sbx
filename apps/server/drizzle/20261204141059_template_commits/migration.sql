ALTER TABLE "repositories" ADD COLUMN "default_branch_head" text;--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "built_commit" text;