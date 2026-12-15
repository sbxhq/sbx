import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import {
  AlreadySubscribed,
  BillingEventNotVerified,
  BillingUnavailable,
  NoBillingAccount,
} from "./errors.ts";
import { BillingPeriod, PaidPlan, Plan, PlanLimits, SubscriptionStatus } from "./fields.ts";

/** A paid plan for one billing period, at the price the payment provider sells it for now. */
export const PlanOffer = Schema.Struct({
  plan: PaidPlan,
  period: BillingPeriod,
  /** In the currency's smallest unit: 499 is $4.99. */
  amount: Schema.Int,
  currency: Schema.String,
});
export type PlanOffer = typeof PlanOffer.Type;

export const CurrentSubscription = Schema.Struct({
  plan: PaidPlan,
  period: BillingPeriod,
  status: SubscriptionStatus,
  currentPeriodEnd: Schema.Date,
  /** Canceled: it ends at `currentPeriodEnd` and the organization moves to Free. */
  cancelAtPeriodEnd: Schema.Boolean,
});
export type CurrentSubscription = typeof CurrentSubscription.Type;

export const PlanUsage = Schema.Struct({
  runningSandboxes: Schema.Int,
  repositories: Schema.Int,
});
export type PlanUsage = typeof PlanUsage.Type;

export const BillingOverview = Schema.Struct({
  plan: Plan,
  limits: PlanLimits,
  usage: PlanUsage,
  subscription: Schema.NullOr(CurrentSubscription),
  /** Empty when the payment provider couldn't be asked; the plan and its limits still hold. */
  offers: Schema.Array(PlanOffer),
});
export type BillingOverview = typeof BillingOverview.Type;

export const PlanChoice = Schema.Struct({ plan: PaidPlan, period: BillingPeriod });
export type PlanChoice = typeof PlanChoice.Type;

export const BillingRedirect = Schema.Struct({ url: Schema.String });
export type BillingRedirect = typeof BillingRedirect.Type;

export class BillingApi extends HttpApiGroup.make("billing")
  .add(
    HttpApiEndpoint.get("getBilling", "/", { success: BillingOverview }),
    HttpApiEndpoint.post("startCheckout", "/checkout", {
      payload: PlanChoice,
      success: BillingRedirect,
      error: [AlreadySubscribed, BillingUnavailable],
    }),
    HttpApiEndpoint.post("openBillingPortal", "/portal", {
      success: BillingRedirect,
      error: [NoBillingAccount, BillingUnavailable],
    }),
  )
  .middleware(Authentication)
  // The payment provider's webhook: its signature over the raw body authenticates it, so it has no
  // payload schema. 500 when sbx couldn't store it, and the provider delivers it again.
  .add(HttpApiEndpoint.post("receiveBillingEvent", "/events", { error: BillingEventNotVerified }))
  .prefix("/api/billing") {}
