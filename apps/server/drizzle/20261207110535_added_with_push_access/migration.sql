ALTER TABLE "repositories" ADD COLUMN "added_with_push_access" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Adding a private repository always took push access; a public one's adder isn't known, so it loses the installation until someone who can push adds it again.
UPDATE "repositories" SET "added_with_push_access" = true WHERE "private" = true;--> statement-breakpoint
UPDATE "repositories" SET "github_installation_id" = NULL WHERE "added_with_push_access" = false;
