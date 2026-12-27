-- The plans before Team are gone; the next BillingSync records each subscription again from Polar.
DELETE FROM "subscriptions";--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "seats" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_plan", ADD CONSTRAINT "subscriptions_plan" CHECK ("plan" in ('pro', 'team'));
