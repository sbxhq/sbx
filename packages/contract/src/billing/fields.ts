import * as Schema from "effect/Schema";

export const Plans = {
  Free: "free",
  Pro: "pro",
  Team: "team",
} as const;

/** An organization without a paid subscription is on Free. */
export const Plan = Schema.Literals(Object.values(Plans));
export type Plan = typeof Plan.Type;

export const PaidPlan = Schema.Literals([Plans.Pro, Plans.Team]);
export type PaidPlan = typeof PaidPlan.Type;

/** Pro is for one person, in their personal organization; Team is for a team organization. */
export const PAID_PLAN_FOR_PERSONAL: { readonly [Name in PaidPlan]: boolean } = {
  [Plans.Pro]: true,
  [Plans.Team]: false,
};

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
 * What a plan allows: how much at once, and which features. `null` is unlimited. Running counts
 * every sandbox that runs or is on its way to running (creating, resuming, restarting, updating);
 * paused, failed and deleting ones don't.
 */
export const PlanLimits = Schema.Struct({
  runningSandboxes: Schema.Int,
  repositories: Schema.NullOr(Schema.Int),
  /** People in the organization; null on Team, where each member is a seat it pays for. */
  members: Schema.NullOr(Schema.Int),
  /** A repository can make its previews open only to the organization's members. */
  privatePreviews: Schema.Boolean,
  pullRequestSandboxes: Schema.Boolean,
  codingAgents: Schema.Boolean,
});
export type PlanLimits = typeof PlanLimits.Type;

/** The features a plan switches on or off, named as in `PlanLimits`. */
export const PlanFeature = Schema.Literals([
  "privatePreviews",
  "pullRequestSandboxes",
  "codingAgents",
]);
export type PlanFeature = typeof PlanFeature.Type;

const PAID_FEATURES = { privatePreviews: true, pullRequestSandboxes: true, codingAgents: true };

export const PLAN_LIMITS: { readonly [Name in Plan]: PlanLimits } = {
  [Plans.Free]: {
    runningSandboxes: 1,
    repositories: 1,
    members: 1,
    privatePreviews: false,
    pullRequestSandboxes: false,
    codingAgents: false,
  },
  [Plans.Pro]: { runningSandboxes: 10, repositories: 3, members: 1, ...PAID_FEATURES },
  [Plans.Team]: { runningSandboxes: 100, repositories: null, members: null, ...PAID_FEATURES },
};

export const PLAN_NAMES: { readonly [Name in Plan]: string } = {
  [Plans.Free]: "Free",
  [Plans.Pro]: "Pro",
  [Plans.Team]: "Team",
};
