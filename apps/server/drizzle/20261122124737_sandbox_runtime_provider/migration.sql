ALTER TABLE "sandboxes" RENAME COLUMN "runtime" TO "runtime_provider";--> statement-breakpoint
ALTER TABLE "sandboxes" RENAME CONSTRAINT "sandboxes_runtime" TO "sandboxes_runtime_provider";--> statement-breakpoint
ALTER TABLE "sandboxes" DROP CONSTRAINT "sandboxes_runtime_provider", ADD CONSTRAINT "sandboxes_runtime_provider" CHECK ("runtime_provider" in ('e2b', 'boat', 'memory'));