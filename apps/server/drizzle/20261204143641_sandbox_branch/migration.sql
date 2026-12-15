ALTER TABLE "sandboxes" ADD COLUMN "branch" text;--> statement-breakpoint
UPDATE "sandboxes" SET "branch" = "repositories"."default_branch" FROM "repositories" WHERE "repositories"."id" = "sandboxes"."repository_id";--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "branch" SET NOT NULL;
