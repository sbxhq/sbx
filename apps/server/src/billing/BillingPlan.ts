import {
  type OrganizationId,
  PLAN_LIMITS,
  PLAN_NAMES,
  Plans,
  RepositoryLimitReached,
  RunningSandboxLimitReached,
} from "@sbx/contract";
import { eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { AuthStore } from "../auth/AuthStore.ts";
import { Database } from "../database/Database.ts";
import { Polar } from "./Polar.ts";
import { subscriptions } from "./schema.ts";

const plural = (count: number, one: string, many: string) => {
  if (count === 1) return `${count} ${one}`;
  return `${count} ${many}`;
};

/**
 * Which plan an organization is on and what it allows, from the subscription sbx recorded last;
 * and recording it anew from Polar, which is the only place a subscription changes.
 */
export class BillingPlan extends Context.Service<BillingPlan>()("@sbx/server/billing/BillingPlan", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const polar = yield* Polar;
    const authStore = yield* AuthStore;

    const currentSubscription = Effect.fn("BillingPlan.currentSubscription")(function* (
      organizationId: OrganizationId,
    ) {
      const [storedSubscription] = yield* database
        .select({
          plan: subscriptions.plan,
          period: subscriptions.period,
          status: subscriptions.status,
          currentPeriodEnd: subscriptions.currentPeriodEnd,
          cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd,
        })
        .from(subscriptions)
        .where(eq(subscriptions.organizationId, organizationId))
        .pipe(Effect.orDie);
      return storedSubscription ?? null;
    });

    const planOf = Effect.fn("BillingPlan.planOf")(function* (organizationId: OrganizationId) {
      const plan = (yield* currentSubscription(organizationId))?.plan ?? Plans.Free;
      return { plan, limits: PLAN_LIMITS[plan] };
    });

    /**
     * Counts with the organization's row locked: called inside the transaction that starts or adds
     * something, two at once can't both take the plan's last place.
     */
    const countLocked = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      counting: Effect.Effect<number>,
    ) {
      yield* authStore.lockOrganization(organizationId);
      return yield* counting;
    });

    /** `countRunning`: the organization's sandboxes that run or are starting, besides this one. */
    const allowRunningSandbox = Effect.fn("BillingPlan.allowRunningSandbox")(function* (
      organizationId: OrganizationId,
      countRunning: Effect.Effect<number>,
    ) {
      const running = yield* countLocked(organizationId, countRunning);
      const planned = yield* planOf(organizationId);
      if (running < planned.limits.runningSandboxes) return;
      const limit = planned.limits.runningSandboxes;
      return yield* new RunningSandboxLimitReached({
        plan: planned.plan,
        limit,
        message: `The ${PLAN_NAMES[planned.plan]} plan runs ${plural(limit, "sandbox", "sandboxes")} at once. Pause one, or move to a bigger plan under Settings → Billing.`,
      });
    });

    const allowRepository = Effect.fn("BillingPlan.allowRepository")(function* (
      organizationId: OrganizationId,
      countRepositories: Effect.Effect<number>,
    ) {
      const repositories = yield* countLocked(organizationId, countRepositories);
      const planned = yield* planOf(organizationId);
      const limit = planned.limits.repositories;
      if (limit === null || repositories < limit) return;
      return yield* new RepositoryLimitReached({
        plan: planned.plan,
        limit,
        message: `The ${PLAN_NAMES[planned.plan]} plan has room for ${plural(limit, "repository", "repositories")}. Remove one, or move to a bigger plan under Settings → Billing.`,
      });
    });

    /**
     * Records the organization's subscription as Polar has it now, whichever event said it
     * changed: one active or trialing subscription is its plan, none is Free.
     */
    const syncSubscription = Effect.fn("BillingPlan.syncSubscription")(function* (
      organizationId: OrganizationId,
    ) {
      const customerState = yield* polar.customerState(organizationId);
      const [activeSubscription] = Option.match(customerState, {
        onNone: () => [],
        onSome: (state) => state.active_subscriptions,
      });
      if (activeSubscription === undefined) {
        yield* database
          .delete(subscriptions)
          .where(eq(subscriptions.organizationId, organizationId))
          .pipe(Effect.orDie);
        return;
      }
      const catalog = yield* polar.catalog;
      const catalogProduct = catalog.find(
        (product) => product.productId === activeSubscription.product_id,
      );
      // Kept as it was rather than dropped to Free: a product is missing its plan, not a payment.
      if (catalogProduct === undefined) {
        return yield* Effect.die(
          new Error(
            `Polar product ${activeSubscription.product_id} has no plan in its metadata, so sbx can't tell which plan it pays for.`,
          ),
        );
      }
      const recordedSubscription = {
        plan: catalogProduct.plan,
        period: catalogProduct.period,
        status: activeSubscription.status,
        currentPeriodEnd: activeSubscription.current_period_end,
        cancelAtPeriodEnd: activeSubscription.cancel_at_period_end,
      };
      yield* database
        .insert(subscriptions)
        .values({ organizationId, ...recordedSubscription })
        .onConflictDoUpdate({ target: subscriptions.organizationId, set: recordedSubscription })
        .pipe(Effect.orDie);
    });

    const recordedOrganizations = database
      .select({ organizationId: subscriptions.organizationId })
      .from(subscriptions)
      .pipe(
        Effect.orDie,
        Effect.map((storedSubscriptions) =>
          storedSubscriptions.map((storedSubscription) => storedSubscription.organizationId),
        ),
      );

    return {
      currentSubscription,
      planOf,
      allowRunningSandbox,
      allowRepository,
      syncSubscription,
      recordedOrganizations,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Polar.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(Database.layer),
  );
}
