ALTER TABLE "repositories" ADD COLUMN "private" boolean;--> statement-breakpoint
CREATE INDEX "repositories_github_id_index" ON "repositories" ("github_id");--> statement-breakpoint
CREATE INDEX "repositories_github_installation_id_index" ON "repositories" ("github_installation_id");--> statement-breakpoint
-- sbx adds a private repository only through an installation, so one it read from GitHub without
-- one was public; the others are read by the next reconcile.
UPDATE "repositories" SET "private" = false WHERE "github_id" IS NOT NULL AND "github_installation_id" IS NULL;
