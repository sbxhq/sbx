ALTER TABLE "providers" ADD COLUMN "key_guide_url" text;--> statement-breakpoint
UPDATE "providers" SET "key_guide_url" = 'https://boat.dev/dashboard?tab=api-keys' WHERE "id" = 'boat';--> statement-breakpoint
UPDATE "providers" SET "key_guide_url" = 'https://e2b.dev/dashboard?tab=keys' WHERE "id" = 'e2b';--> statement-breakpoint
UPDATE "providers" SET "key_guide_url" = 'https://app.daytona.io/dashboard/keys' WHERE "id" = 'daytona';--> statement-breakpoint
UPDATE "providers" SET "key_guide_url" = 'https://modal.com/settings/tokens' WHERE "id" = 'modal';
