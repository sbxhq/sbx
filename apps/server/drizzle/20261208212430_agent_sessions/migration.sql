CREATE TABLE "agent_sessions" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"agent_account_id" text NOT NULL,
	"vendor_session_id" text NOT NULL,
	"sandbox_id" text NOT NULL CONSTRAINT "agent_sessions_one_per_sandbox" UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_sessions_one_per_vendor_session" UNIQUE("agent_account_id","vendor_session_id")
);
--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_agent_account_id_agent_accounts_id_fkey" FOREIGN KEY ("agent_account_id") REFERENCES "agent_accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_sandbox_id_sandboxes_id_fkey" FOREIGN KEY ("sandbox_id") REFERENCES "sandboxes"("id") ON DELETE CASCADE;