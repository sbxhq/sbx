ALTER TABLE "providers" DROP CONSTRAINT "providers_id", ADD CONSTRAINT "providers_id" CHECK ("id" in ('e2b', 'boat', 'daytona', 'modal', 'instabox', 'superserve', 'sprites', 'vercel', 'boxd', 'sailboxes', 'beam'));--> statement-breakpoint
INSERT INTO "providers" ("id", "name", "self_hostable", "key_parts", "key_guide_url") VALUES
  ('beam', 'Beam', false, '{"API key"}', 'https://platform.beam.cloud/settings/api-keys');
