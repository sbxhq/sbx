ALTER TABLE "connections" ADD COLUMN "settings" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "providers" ADD COLUMN "connection_settings" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_settings" CHECK (jsonb_typeof("settings") = 'object');--> statement-breakpoint
ALTER TABLE "providers" ADD CONSTRAINT "providers_connection_settings" CHECK (jsonb_typeof("connection_settings") = 'array');--> statement-breakpoint
ALTER TABLE "providers" DROP CONSTRAINT "providers_id", ADD CONSTRAINT "providers_id" CHECK ("id" in ('e2b', 'boat', 'daytona', 'modal', 'instabox', 'superserve', 'sprites', 'vercel', 'boxd', 'sailboxes'));--> statement-breakpoint
INSERT INTO "providers" ("id", "name", "self_hostable", "key_parts", "key_guide_url", "connection_settings") VALUES
  ('vercel', 'Vercel', false, '{"API key"}', 'https://vercel.com/docs/accounts/access-tokens#create-an-access-token', '[{"name": "team", "label": "Team", "choices": "listed"}]'::jsonb),
  ('boxd', 'boxd', false, '{"API key"}', 'https://docs.boxd.sh/cli/authentication#api-keys', '[]'::jsonb),
  ('sailboxes', 'Sailboxes', false, '{"API key"}', 'https://docs.sailresearch.com/api-keys', '[]'::jsonb);
