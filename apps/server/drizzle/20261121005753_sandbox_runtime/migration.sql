-- Sandboxes from before this column ran nowhere; they get the in-process fake.
ALTER TABLE "sandboxes" ADD COLUMN "runtime" text NOT NULL DEFAULT 'memory';--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "runtime" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "sandboxes" DROP COLUMN "branch";--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_runtime" CHECK ("runtime" in ('e2b', 'boat', 'memory'));