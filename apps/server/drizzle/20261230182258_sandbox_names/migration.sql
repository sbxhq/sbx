ALTER TABLE "sandboxes" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "sandboxes" ADD COLUMN "ssh_host" text;--> statement-breakpoint
-- A sandbox that is there keeps the host it had, `<repository>-<branch>-<six characters of its id>.sbx`,
-- since saved SSH environments name it.
UPDATE "sandboxes" SET
  "name" = concat_ws('-', coalesce(nullif("words"."branch", ''), 'sandbox'), right("sandboxes"."id", 6)),
  "ssh_host" = concat("words"."host", '-', right("sandboxes"."id", 6), '.sbx')
FROM (
  SELECT "each"."id",
    regexp_replace(left(trim(BOTH '-' FROM regexp_replace(lower(coalesce("each"."branch", '')), '[^a-z0-9]+', '-', 'g')), 33), '-+$', '') AS "branch",
    regexp_replace(left(trim(BOTH '-' FROM regexp_replace(lower(concat(coalesce("repositories"."name", 'sandbox'), '-', "each"."branch")), '[^a-z0-9]+', '-', 'g')), 52), '-+$', '') AS "host"
  FROM "sandboxes" AS "each"
  LEFT JOIN "repositories" ON "repositories"."id" = "each"."repository_id"
) AS "words"
WHERE "words"."id" = "sandboxes"."id";--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "sandboxes" ALTER COLUMN "ssh_host" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sandboxes_organization_id_ssh_host_index" ON "sandboxes" ("organization_id","ssh_host");
