ALTER TABLE "agent_accounts" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_accounts_one_per_organization_and_vendor" ON "agent_accounts" ("organization_id","vendor_id") WHERE "user_id" is null;--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_member_unless_the_organizations" CHECK (("user_id" is null) = ("vendor_id" in ('claude')));--> statement-breakpoint
ALTER TABLE "agent_accounts" DROP CONSTRAINT "agent_accounts_vendor_id", ADD CONSTRAINT "agent_accounts_vendor_id" CHECK ("vendor_id" in ('amp', 'claude'));