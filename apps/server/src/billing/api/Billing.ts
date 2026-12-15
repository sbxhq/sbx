import {
  AlreadySubscribed,
  BillingPeriod,
  BillingUnavailable,
  NoBillingAccount,
  type OrganizationId,
  PaidPlan,
  PLAN_NAMES,
  type PlanOffer,
  type PlanChoice,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Repository } from "../../repository/Repository.ts";
import { SandboxStore } from "../../sandbox/SandboxStore.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import { BillingPlan } from "../BillingPlan.ts";
import type { PolarError } from "../errors.ts";
import { Polar } from "../Polar.ts";

const unavailable = (polarError: PolarError) =>
  new BillingUnavailable({ message: polarError.message });

/** Starter before Pro, monthly before yearly. */
const offerRank = (planOffer: PlanOffer) =>
  PaidPlan.literals.indexOf(planOffer.plan) * BillingPeriod.literals.length +
  BillingPeriod.literals.indexOf(planOffer.period);

/** The organization's plan and what it uses of it; paying, changing plan and canceling at Polar. */
export class Billing extends Context.Service<Billing>()("@sbx/server/billing/api/Billing", {
  make: Effect.gen(function* () {
    const polar = yield* Polar;
    const billingPlan = yield* BillingPlan;
    const sandboxStore = yield* SandboxStore;
    const repository = yield* Repository;
    const { authUrl } = yield* ServerConfig;

    const settingsUrl = new URL("/?settings=billing", authUrl).href;

    const overview = Effect.fn("Billing.overview")(function* (organizationId: OrganizationId) {
      const planned = yield* billingPlan.planOf(organizationId);
      // Without Polar the plan still holds; only the offers are missing until it answers.
      const offers = yield* polar.catalog.pipe(
        Effect.map((catalog) =>
          catalog
            .flatMap((catalogProduct) => Option.toArray(catalogProduct.offer))
            .toSorted((left, right) => offerRank(left) - offerRank(right)),
        ),
        Effect.catchTag("PolarError", (error) =>
          Effect.logWarning("Reading the plans from Polar failed", { message: error.message }).pipe(
            Effect.as([]),
          ),
        ),
      );
      return {
        plan: planned.plan,
        limits: planned.limits,
        usage: {
          runningSandboxes: yield* sandboxStore.countRunning(organizationId, null),
          repositories: yield* repository.countRepositories(organizationId),
        },
        subscription: yield* billingPlan.currentSubscription(organizationId),
        offers,
      };
    });

    /** The subscription is recorded from Polar's event, never here. */
    const startCheckout = Effect.fn("Billing.startCheckout")(function* (
      organizationId: OrganizationId,
      planChoice: PlanChoice,
    ) {
      if ((yield* billingPlan.currentSubscription(organizationId)) !== null) {
        return yield* new AlreadySubscribed({
          message: "The organization pays for a plan already; change it under Manage billing.",
        });
      }
      const catalog = yield* polar.catalog.pipe(Effect.mapError(unavailable));
      const catalogProduct = catalog.find(
        (product) =>
          product.plan === planChoice.plan &&
          product.period === planChoice.period &&
          Option.isSome(product.offer),
      );
      if (catalogProduct === undefined) {
        return yield* new BillingUnavailable({
          message: `The ${PLAN_NAMES[planChoice.plan]} plan isn't on sale by the ${planChoice.period} right now.`,
        });
      }
      const url = yield* polar
        .createCheckout({
          productId: catalogProduct.productId,
          organizationId,
          successUrl: `${settingsUrl}&checkout=succeeded`,
          returnUrl: settingsUrl,
        })
        .pipe(Effect.mapError(unavailable));
      return { url };
    });

    const openPortal = Effect.fn("Billing.openPortal")(function* (organizationId: OrganizationId) {
      const customerState = yield* polar
        .customerState(organizationId)
        .pipe(Effect.mapError(unavailable));
      if (Option.isNone(customerState)) {
        return yield* new NoBillingAccount({
          message: "The organization has never paid, so it has no billing account yet.",
        });
      }
      const url = yield* polar
        .createPortalSession(organizationId, settingsUrl)
        .pipe(Effect.mapError(unavailable));
      return { url };
    });

    return { overview, startCheckout, openPortal };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(BillingPlan.layer),
    Layer.provide(Polar.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Repository.layer),
    Layer.provide(ServerConfig.layer),
  );
}
