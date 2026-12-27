import { BillingPeriod, PaidPlan, SubscriptionId, SubscriptionStatus } from "@sbx/contract";
import { boolean, check, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";

/**
 * An organization's paid subscription, as the payment provider last told sbx: one row while it pays,
 * none on Free. Written only from the provider's state (`BillingPlan.syncSubscription`), never from
 * a checkout's redirect.
 */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: prefixedId(SubscriptionId, "subscription"),
    organizationId: organizationId().unique(),
    plan: text("plan").$type<PaidPlan>().notNull(),
    period: text("period").$type<BillingPeriod>().notNull(),
    status: text("status").$type<SubscriptionStatus>().notNull(),
    /** The seats paid for, on a plan that pays per seat; null on Pro. */
    seats: integer("seats"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }).notNull(),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull(),
    ...timestamps(),
  },
  (table) => [
    check("subscriptions_plan", isOneOf(table.plan, PaidPlan.literals)),
    check("subscriptions_period", isOneOf(table.period, BillingPeriod.literals)),
    check("subscriptions_status", isOneOf(table.status, SubscriptionStatus.literals)),
  ],
);

export type StoredSubscription = typeof subscriptions.$inferSelect;
