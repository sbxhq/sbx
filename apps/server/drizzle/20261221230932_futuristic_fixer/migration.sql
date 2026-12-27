-- A row with no member was an open link; its secret is gone with token_hash, and the next session sends a new one.
DELETE FROM "agent_links" WHERE "user_id" IS NULL;--> statement-breakpoint
ALTER TABLE "agent_links" DROP CONSTRAINT "agent_links_token_hash";--> statement-breakpoint
ALTER TABLE "agent_links" DROP COLUMN "token_hash";--> statement-breakpoint
ALTER TABLE "agent_links" DROP COLUMN "link_sent_at";--> statement-breakpoint
ALTER TABLE "agent_links" ALTER COLUMN "user_id" SET NOT NULL;