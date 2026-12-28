-- Every organization's slug was its id. Each gets a readable one by the rule new ones follow
-- (`slugBaseOf` in the contract): a team's from its name; a personal one's from its person's name,
-- else the part of their email before the @. The first to have a slug keeps it; the others, and a
-- slug sbx reserves, get eight characters of their id's hash, so no two suffixed slugs collide
-- (three, as new ones get, would: a deployment's migration can't retry with another).
WITH "sources" AS (
  SELECT
    "organizations"."id",
    "organizations"."personal",
    "organizations"."created_at",
    CASE WHEN "organizations"."personal" THEN coalesce("users"."name", "organizations"."name") ELSE "organizations"."name" END AS "name",
    split_part(coalesce("users"."email", ''), '@', 1) AS "email_name"
  FROM "organizations"
  LEFT JOIN "members" ON "members"."organization_id" = "organizations"."id" AND "organizations"."personal" AND "members"."role" = 'owner'
  LEFT JOIN "users" ON "users"."id" = "members"."user_id"
  WHERE "organizations"."slug" = "organizations"."id"
), "bases" AS (
  SELECT
    "id",
    "created_at",
    coalesce(
      nullif(regexp_replace(left(trim(BOTH '-' FROM regexp_replace(regexp_replace(normalize(translate(lower("name"), 'ıøłđ', 'iold'), NFKD), '[\u0300-\u036f]', '', 'g'), '[^a-z0-9]+', '-', 'g')), 40), '-+$', ''), ''),
      CASE WHEN "personal" THEN nullif(regexp_replace(left(trim(BOTH '-' FROM regexp_replace(regexp_replace(normalize(translate(lower("email_name"), 'ıøłđ', 'iold'), NFKD), '[\u0300-\u036f]', '', 'g'), '[^a-z0-9]+', '-', 'g')), 40), '-+$', ''), '') END,
      CASE WHEN "personal" THEN 'workspace' ELSE 'team' END
    ) AS "base"
  FROM "sources"
), "ranked" AS (
  SELECT "id", "base", row_number() OVER (PARTITION BY "base" ORDER BY "created_at", "id") AS "rank"
  FROM "bases"
)
UPDATE "organizations" SET "slug" = CASE
  WHEN "ranked"."rank" = 1
    AND "ranked"."base" <> ALL (ARRAY['account', 'accounts', 'admin', 'agent-links', 'api', 'app', 'assets', 'billing', 'blog', 'cdn-cgi', 'dashboard', 'delete-account', 'device', 'docs', 'email', 'forgot-password', 'get-started', 'health', 'help', 'invitations', 'login', 'logos', 'logout', 'new', 'onboarding', 'organizations', 'pricing', 'privacy', 'repositories', 'reset-password', 'sandboxes', 'sbx', 'settings', 'sign-in', 'sign-out', 'sign-up', 'signup', 'src', 'static', 'status', 'support', 'team', 'teams', 'terms', 'www'])
    AND NOT EXISTS (SELECT 1 FROM "organizations" AS "kept" WHERE "kept"."slug" = "ranked"."base")
  THEN "ranked"."base"
  ELSE regexp_replace(left("ranked"."base", 31), '-+$', '') || '-' || substr(md5("ranked"."id"), 1, 8)
END
FROM "ranked"
WHERE "organizations"."id" = "ranked"."id";
