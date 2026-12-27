CREATE TABLE "tunnels" (
	"id" text PRIMARY KEY,
	"organization_id" text NOT NULL,
	"sandbox_id" text NOT NULL UNIQUE,
	"cloudflare_tunnel_id" text,
	"label" text NOT NULL UNIQUE,
	"ports" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"connected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_organization_id_organizations_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id");--> statement-breakpoint
ALTER TABLE "tunnels" ADD CONSTRAINT "tunnels_sandbox_id_sandboxes_id_fkey" FOREIGN KEY ("sandbox_id") REFERENCES "sandboxes"("id") ON DELETE CASCADE;