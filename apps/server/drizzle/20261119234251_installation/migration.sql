CREATE TABLE "installation" (
	"id" boolean PRIMARY KEY DEFAULT true,
	"setup_token_hash" text,
	"setup_finished_at" timestamp with time zone,
	"installed_release" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installation_single_row" CHECK ("id")
);
