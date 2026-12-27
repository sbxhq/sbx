-- Every invitation made an owner until roles. Each team keeps its earliest owner;
-- every other owner, and every pending invitation as an owner, becomes an admin.
UPDATE "members" SET "role" = 'admin'
WHERE "role" = 'owner'
  AND "organization_id" IN (SELECT "id" FROM "organizations" WHERE "personal" = false)
  AND "id" <> (
    SELECT "earliest"."id" FROM "members" AS "earliest"
    WHERE "earliest"."organization_id" = "members"."organization_id"
      AND "earliest"."role" = 'owner'
    ORDER BY "earliest"."created_at", "earliest"."id"
    LIMIT 1
  );--> statement-breakpoint
UPDATE "invitations" SET "role" = 'admin' WHERE "role" = 'owner' AND "status" = 'pending';
