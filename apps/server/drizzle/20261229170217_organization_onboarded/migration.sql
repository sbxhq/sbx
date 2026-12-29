ALTER TABLE "organizations" ADD COLUMN "onboarded_at" timestamp with time zone;--> statement-breakpoint
-- A team is onboarded once a sandbox's app came up. The history says when, also of deleted ones.
UPDATE "organizations" SET "onboarded_at" = "came_up"."at"
FROM (
  SELECT "organization_id", min("created_at") AS "at"
  FROM "sandbox_events"
  WHERE "type" = 'application_changed' AND split_part("detail", ':', 1) IN ('healthy', 'unverified')
  GROUP BY "organization_id"
) AS "came_up"
WHERE "organizations"."id" = "came_up"."organization_id";
