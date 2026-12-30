ALTER TABLE "sandboxes" ADD COLUMN "start_step" text;--> statement-breakpoint
ALTER TABLE "sandboxes" ADD COLUMN "start_step_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sandboxes" ADD CONSTRAINT "sandboxes_start_step" CHECK ("start_step" in ('machine', 'repository', 'services', 'setup', 'app'));