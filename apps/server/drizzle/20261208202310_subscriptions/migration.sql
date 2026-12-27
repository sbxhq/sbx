CREATE TABLE "subscriptions" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL UNIQUE,
	"plan" text NOT NULL,
	"period" text NOT NULL,
	"status" text NOT NULL,
	"current_period_end" timestamp with time zone NOT NULL,
	"cancel_at_period_end" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_plan" CHECK ("plan" in ('starter', 'pro')),
	CONSTRAINT "subscriptions_period" CHECK ("period" in ('month', 'year')),
	CONSTRAINT "subscriptions_status" CHECK ("status" in ('active', 'trialing'))
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");