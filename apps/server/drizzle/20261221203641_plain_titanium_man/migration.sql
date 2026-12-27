CREATE TABLE "agent_links" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"agent_account_id" text NOT NULL,
	"email" text NOT NULL,
	"user_id" text,
	"token_hash" text CONSTRAINT "agent_links_token_hash" UNIQUE,
	"link_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_links_one_per_account_and_email" UNIQUE("agent_account_id","email"),
	CONSTRAINT "agent_links_email_lower_case" CHECK ("email" = lower("email"))
);
--> statement-breakpoint
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_agent_account_id_agent_accounts_id_fkey" FOREIGN KEY ("agent_account_id") REFERENCES "agent_accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_links" ADD CONSTRAINT "agent_links_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;