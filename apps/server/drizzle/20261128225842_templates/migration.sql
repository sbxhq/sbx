ALTER TABLE "images" DROP CONSTRAINT "images_one_per_connection";--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "repository_id" text;--> statement-breakpoint
ALTER TABLE "images" ADD COLUMN "built_fingerprint" text;--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_one_per_connection_and_repository" UNIQUE NULLS NOT DISTINCT("connection_id","repository_id");--> statement-breakpoint
ALTER TABLE "images" ADD CONSTRAINT "images_repository_id_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE;