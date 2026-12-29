-- Tinybird's region is its first and only setting; a token works in one region, so the token reveals it.
UPDATE "services" SET "account_settings" = jsonb_set("account_settings", '{0,detected}', 'true'::jsonb) WHERE "id" = 'tinybird';
