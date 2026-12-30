import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { TeamName } from "../account/fields.ts";
import { RequiredAction } from "../organization/roles.ts";
import {
  AlreadySubscribed,
  BillingEventNotVerified,
  BillingUnavailable,
  NoBillingAccount,
  PlanNotForOrganization,
  SeatsNotChangeable,
} from "./errors.ts";
import { BillingPeriod, PaidPlan, Plan, PlanLimits, SubscriptionStatus } from "./fields.ts";

/** A paid plan for one billing period, at the price the payment provider sells it for now. */
export const PlanOffer = Schema.Struct({
  plan: PaidPlan,
  period: BillingPeriod,
  /** In the currency's smallest unit: 799 is $7.99. */
  amount: Schema.Int,
  currency: Schema.String,
  /** A plan that pays per seat: the seats `amount` includes, and what each one more costs. */
  seats: Schema.NullOr(Schema.Struct({ included: Schema.Int, amount: Schema.Int })),
});
export type PlanOffer = typeof PlanOffer.Type;

export const CurrentSubscription = Schema.Struct({
  plan: PaidPlan,
  period: BillingPeriod,
  status: SubscriptionStatus,
  /** The seats paid for, on a plan that pays per seat. */
  seats: Schema.NullOr(Schema.Int),
  currentPeriodEnd: Schema.Date,
  /** Canceled: it ends at `currentPeriodEnd` and the organization moves to Free. */
  cancelAtPeriodEnd: Schema.Boolean,
});
export type CurrentSubscription = typeof CurrentSubscription.Type;

export const PlanUsage = Schema.Struct({
  runningSandboxes: Schema.Int,
  repositories: Schema.Int,
  /** Members: each takes one seat on a plan that pays per seat. */
  seats: Schema.Int,
});
export type PlanUsage = typeof PlanUsage.Type;

export const BillingOverview = Schema.Struct({
  plan: Plan,
  limits: PlanLimits,
  /** On Free only until its trial, which is being set up, is recorded. */
  trialStarting: Schema.Boolean,
  usage: PlanUsage,
  subscription: Schema.NullOr(CurrentSubscription),
  /** Empty when the payment provider couldn't be asked; the plan and its limits still hold. */
  offers: Schema.Array(PlanOffer),
  /** Team by the month, what a new team costs from any organization; null like `offers`' empty. */
  newTeamOffer: Schema.NullOr(PlanOffer),
});
export type BillingOverview = typeof BillingOverview.Type;

export const PlanChoice = Schema.Struct({ plan: PaidPlan, period: BillingPeriod });
export type PlanChoice = typeof PlanChoice.Type;

/** A team to create once its Team subscription is paid; the person asking owns it. */
export const TeamChoice = Schema.Struct({ name: TeamName, period: BillingPeriod });
export type TeamChoice = typeof TeamChoice.Type;

export const SeatChange = Schema.Struct({ seats: Schema.Int.check(Schema.isGreaterThan(0)) });
export type SeatChange = typeof SeatChange.Type;

export const BillingRedirect = Schema.Struct({ url: Schema.String });
export type BillingRedirect = typeof BillingRedirect.Type;

export class BillingApi extends HttpApiGroup.make("billing")
  .add(
    HttpApiEndpoint.get("getBilling", "/", { success: BillingOverview }),
    HttpApiEndpoint.post("startCheckout", "/checkout", {
      payload: PlanChoice,
      success: BillingRedirect,
      error: [AlreadySubscribed, PlanNotForOrganization, BillingUnavailable],
    }).annotate(RequiredAction, "manageBilling"),
    // The team doesn't exist until the payment provider says it's paid; then sbx creates it.
    HttpApiEndpoint.post("startTeamCheckout", "/team-checkout", {
      payload: TeamChoice,
      success: BillingRedirect,
      error: BillingUnavailable,
    }),
    // Charged now, prorated; the seats are recorded from the provider's event like any change.
    HttpApiEndpoint.post("changeSeats", "/seats", {
      payload: SeatChange,
      error: [SeatsNotChangeable, BillingUnavailable],
    }).annotate(RequiredAction, "manageBilling"),
    HttpApiEndpoint.post("openBillingPortal", "/portal", {
      success: BillingRedirect,
      error: [NoBillingAccount, BillingUnavailable],
    }).annotate(RequiredAction, "manageBilling"),
  )
  .middleware(Authentication)
  // The payment provider's webhook: its signature over the raw body authenticates it, so it has no
  // payload schema. 500 when sbx couldn't store it, and the provider delivers it again.
  .add(HttpApiEndpoint.post("receiveBillingEvent", "/events", { error: BillingEventNotVerified }))
  .prefix("/api/billing") {}
