CREATE TABLE "agent_accounts" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"key_status" text DEFAULT 'unchecked' NOT NULL,
	"controller_problem" text,
	"reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_accounts_one_per_member_and_vendor" UNIQUE("organization_id","user_id","vendor_id"),
	CONSTRAINT "agent_accounts_vendor_id" CHECK ("vendor_id" in ('amp')),
	CONSTRAINT "agent_accounts_key_status" CHECK ("key_status" in ('unchecked', 'accepted', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;