ALTER TABLE "providers" DROP CONSTRAINT "providers_id", ADD CONSTRAINT "providers_id" CHECK ("id" in ('e2b', 'boat', 'daytona', 'modal', 'instabox', 'superserve', 'sprites'));--> statement-breakpoint
INSERT INTO "providers" ("id", "name", "self_hostable", "key_parts", "key_guide_url") VALUES
  ('instabox', 'InstaBox', false, '{"API key"}', 'https://instabox.sh/docs/api-keys'),
  ('superserve', 'Superserve', false, '{"API key"}', 'https://docs.superserve.ai/api-key'),
  ('sprites', 'Sprites', false, '{"API key"}', 'https://docs.fly.io/sprites/sprites-2/scoped-tokens#create-a-root-token-in-the-dashboard');
