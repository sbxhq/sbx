import * as Schema from "effect/Schema";

import { PaidPlan, Plan, PlanFeature } from "./fields.ts";

/** The organization pays already: it changes plan or period in the billing portal. */
export class AlreadySubscribed extends Schema.TaggedError<AlreadySubscribed>()(
  "AlreadySubscribed",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The organization has never paid, so the payment provider has no billing portal for it. */
export class NoBillingAccount extends Schema.TaggedError<NoBillingAccount>()(
  "NoBillingAccount",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** The payment provider refused or didn't answer; `message` is its reason. Trying again may work. */
export class BillingUnavailable extends Schema.TaggedError<BillingUnavailable>()(
  "BillingUnavailable",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** A delivery to the billing webhook that isn't signed with its secret, or arrived too late. */
export class BillingEventNotVerified extends Schema.TaggedError<BillingEventNotVerified>()(
  "BillingEventNotVerified",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

/**
 * Starting one more sandbox would run more at once than the plan allows. Sandboxes already running
 * keep running; pausing one, or a bigger plan, makes room.
 */
export class RunningSandboxLimitReached extends Schema.TaggedError<RunningSandboxLimitReached>()(
  "RunningSandboxLimitReached",
  { plan: Plan, limit: Schema.Int, message: Schema.String },
  { httpApiStatus: 402 },
) {}

export class RepositoryLimitReached extends Schema.TaggedError<RepositoryLimitReached>()(
  "RepositoryLimitReached",
  { plan: Plan, limit: Schema.Int, message: Schema.String },
  { httpApiStatus: 402 },
) {}

/** The feature isn't on the organization's plan; a bigger plan has it. */
export class PlanFeatureNotIncluded extends Schema.TaggedError<PlanFeatureNotIncluded>()(
  "PlanFeatureNotIncluded",
  { plan: Plan, feature: PlanFeature, message: Schema.String },
  { httpApiStatus: 402 },
) {}

/** Pro is bought for a personal organization and Team for a team organization, not the other way. */
export class PlanNotForOrganization extends Schema.TaggedError<PlanNotForOrganization>()(
  "PlanNotForOrganization",
  { plan: PaidPlan, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The organization's subscription has no seats, or would have fewer than its members. */
export class SeatsNotChangeable extends Schema.TaggedError<SeatsNotChangeable>()(
  "SeatsNotChangeable",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}
