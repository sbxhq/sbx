import * as Schema from "effect/Schema";

export const Plans = {
  Free: "free",
  Starter: "starter",
  Pro: "pro",
} as const;

/** An organization without a paid subscription is on Free. */
export const Plan = Schema.Literals(Object.values(Plans));
export type Plan = typeof Plan.Type;

export const PaidPlan = Schema.Literals([Plans.Starter, Plans.Pro]);
export type PaidPlan = typeof PaidPlan.Type;

export const BillingPeriods = {
  Month: "month",
  Year: "year",
} as const;

export const BillingPeriod = Schema.Literals(Object.values(BillingPeriods));
export type BillingPeriod = typeof BillingPeriod.Type;

/** A subscription that pays for its plan now; one that lapsed leaves the organization on Free. */
export const SubscriptionStatus = Schema.Literals(["active", "trialing"]);
export type SubscriptionStatus = typeof SubscriptionStatus.Type;

/**
 * What a plan allows. Every feature is on every plan; the plans differ only in these. `null` is
 * unlimited. Running counts every sandbox that runs or is on its way to running (creating,
 * resuming, restarting, updating); paused, failed and deleting ones don't.
 */
export const PlanLimits = Schema.Struct({
  runningSandboxes: Schema.Int,
  repositories: Schema.NullOr(Schema.Int),
});
export type PlanLimits = typeof PlanLimits.Type;

export const PLAN_LIMITS: { readonly [Name in Plan]: PlanLimits } = {
  [Plans.Free]: { runningSandboxes: 1, repositories: 1 },
  [Plans.Starter]: { runningSandboxes: 3, repositories: 3 },
  [Plans.Pro]: { runningSandboxes: 10, repositories: null },
};

export const PLAN_NAMES: { readonly [Name in Plan]: string } = {
  [Plans.Free]: "Free",
  [Plans.Starter]: "Starter",
  [Plans.Pro]: "Pro",
};
