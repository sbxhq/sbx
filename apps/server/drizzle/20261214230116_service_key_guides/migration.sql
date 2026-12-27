ALTER TABLE "services" ADD COLUMN "key_guide_url" text;--> statement-breakpoint
UPDATE "services" SET "key_guide_url" = 'https://neon.com/docs/manage/api-keys' WHERE "id" = 'neon';--> statement-breakpoint
UPDATE "services" SET "key_guide_url" = 'https://planetscale.com/docs/api/service-tokens' WHERE "id" = 'planetscale';--> statement-breakpoint
UPDATE "services" SET "key_guide_url" = 'https://www.tinybird.co/docs/classic/administration/auth-tokens' WHERE "id" = 'tinybird';--> statement-breakpoint
UPDATE "services" SET "key_guide_url" = 'https://infisical.com/docs/documentation/platform/identities/universal-auth' WHERE "id" = 'infisical';
