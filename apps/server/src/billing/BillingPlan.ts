import {
  type OrganizationId,
  PAID_PLAN_FOR_PERSONAL,
  PLAN_LIMITS,
  PLAN_NAMES,
  type PlanFeature,
  PlanFeatureNotIncluded,
  Plans,
  RepositoryLimitReached,
  RunningSandboxLimitReached,
} from "@sbx/contract";
import { eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import { AuthStore } from "../auth/AuthStore.ts";
import { Database } from "../database/Database.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { organizationSecretPath } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { BillingTrial, BillingTrialJob, newTrialJobOf } from "./messages.ts";
import { Polar, type SubscriptionMetadata } from "./Polar.ts";
import { subscriptions } from "./schema.ts";

const FEATURE_NAMES: { readonly [Feature in PlanFeature]: string } = {
  privatePreviews: "Private previews",
  pullRequestSandboxes: "Pull request sandboxes",
  codingAgents: "Coding agents",
};

/**
 * How long after it is made a personal organization can still start its trial: the trial's own
 * length is the Pro product's, set in Polar.
 */
const TRIAL_WINDOW_DAYS = 7;

/** How many more times, a second apart, a trial just made is looked for in Polar's customer state. */
const TRIAL_LISTED_CHECKS = 5;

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
    const secretStore = yield* SecretStore;
    const outbox = yield* Outbox;

    const currentSubscription = Effect.fn("BillingPlan.currentSubscription")(function* (
      organizationId: OrganizationId,
    ) {
      const [storedSubscription] = yield* database
        .select({
          plan: subscriptions.plan,
          period: subscriptions.period,
          status: subscriptions.status,
          seats: subscriptions.seats,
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
     * The plan as a person sees it: on Free while its trial starts, it says so. The job is read
     * before the plan, so a trial recorded in between shows as the plan it gave, never as Free.
     */
    const shownPlanOf = Effect.fn("BillingPlan.shownPlanOf")(function* (
      organizationId: OrganizationId,
    ) {
      const trialUnfinished = yield* outbox.isUnfinished(
        BillingTrialJob,
        newTrialJobOf(organizationId),
      );
      const planned = yield* planOf(organizationId);
      return { ...planned, trialStarting: trialUnfinished && planned.plan === Plans.Free };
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
        message: `The ${PLAN_NAMES[planned.plan]} plan runs ${plural(limit, "sandbox", "sandboxes")} at once. Pause one, or move to a bigger plan under Settings → Plan and billing.`,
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
        message: `The ${PLAN_NAMES[planned.plan]} plan has room for ${plural(limit, "repository", "repositories")}. Remove one, or move to a bigger plan under Settings → Plan and billing.`,
      });
    });

    const includes = Effect.fn("BillingPlan.includes")(function* (
      organizationId: OrganizationId,
      planFeature: PlanFeature,
    ) {
      return (yield* planOf(organizationId)).limits[planFeature];
    });

    const allowFeature = Effect.fn("BillingPlan.allowFeature")(function* (
      organizationId: OrganizationId,
      planFeature: PlanFeature,
    ) {
      const planned = yield* planOf(organizationId);
      if (planned.limits[planFeature]) return;
      return yield* new PlanFeatureNotIncluded({
        plan: planned.plan,
        feature: planFeature,
        message: `${FEATURE_NAMES[planFeature]} aren't on the ${PLAN_NAMES[planned.plan]} plan. Move to Pro, or Team for a team, under Settings → Plan and billing.`,
      });
    });

    /**
     * Why one more person can't join, or null when they can: a plan that pays per seat has room for
     * as many members as it has seats, any other for its `members`.
     */
    const memberRefusal = Effect.fn("BillingPlan.memberRefusal")(function* (
      organizationId: OrganizationId,
    ) {
      const subscription = yield* currentSubscription(organizationId);
      const plan = subscription?.plan ?? Plans.Free;
      const seats = subscription?.seats ?? null;
      const members = yield* authStore.countMembers(organizationId);
      if (seats !== null) {
        if (members < seats) return null;
        return `All ${plural(seats, "seat", "seats")} of the team's plan are taken. Add a seat under Settings → Plan and billing.`;
      }
      const limit = PLAN_LIMITS[plan].members;
      if (limit === null || members < limit) return null;
      return `Inviting people needs the Team plan. Move to Team under Settings → Plan and billing.`;
    });

    /**
     * A team bought before it existed: its checkout named it, and its organization id is the
     * customer's. Made with its secret folder, as Better Auth's teams are, and only once.
     */
    const createTeamPaidFor = Effect.fn("BillingPlan.createTeamPaidFor")(function* (
      organizationId: OrganizationId,
      subscriptionMetadata: SubscriptionMetadata,
    ) {
      if (Option.isSome(yield* authStore.organizationKind(organizationId))) return true;
      const name = subscriptionMetadata.sbx_team_name;
      const ownerUserId = subscriptionMetadata.sbx_team_owner_user_id;
      if (name === undefined || ownerUserId === undefined) return false;
      // The secret store refuses a folder that exists, as after a sync that stopped before the team.
      yield* secretStore.createFolder(organizationSecretPath(organizationId)).pipe(
        Effect.catchIf(
          (error) => error.failure === "rejected",
          () => Effect.void,
        ),
        Effect.orDie,
      );
      if (!(yield* authStore.createPaidTeam({ organizationId, name, ownerUserId }))) {
        yield* Effect.logError("A paid team's owner deleted their account before it was created", {
          organizationId,
        });
        return false;
      }
      yield* Effect.logInfo("Created a team its owner paid for", { organizationId });
      return true;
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
      // A customer whose organization isn't there and named no team: nothing to record it on.
      if (!(yield* createTeamPaidFor(organizationId, activeSubscription.metadata))) {
        return yield* Effect.logWarning("A subscription's organization doesn't exist", {
          organizationId,
        });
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
      // Polar's portal can move a subscription to the other kind's product; kept as it was, like
      // a product without a plan, since a personal organization is never on Team nor a team on Pro.
      const personal = Option.exists(
        yield* authStore.organizationKind(organizationId),
        (organizationKind) => organizationKind.personal,
      );
      if (PAID_PLAN_FOR_PERSONAL[catalogProduct.plan] !== personal) {
        return yield* Effect.die(
          new Error(
            `Polar product ${activeSubscription.product_id} pays for ${catalogProduct.plan}, which organization ${organizationId} can't be on.`,
          ),
        );
      }
      const recordedSubscription = {
        plan: catalogProduct.plan,
        period: catalogProduct.period,
        status: activeSubscription.status,
        seats: activeSubscription.seats,
        currentPeriodEnd: activeSubscription.current_period_end,
        cancelAtPeriodEnd: activeSubscription.cancel_at_period_end,
      };
      yield* database
        .insert(subscriptions)
        .values({ organizationId, ...recordedSubscription })
        .onConflictDoUpdate({ target: subscriptions.organizationId, set: recordedSubscription })
        .pipe(Effect.orDie);
    });

    /** The personal organizations still in their trial window, with their owner's address. */
    const trialCandidates = Effect.gen(function* () {
      const since = DateTime.toDate(
        DateTime.subtract(yield* DateTime.now, { days: TRIAL_WINDOW_DAYS }),
      );
      return yield* authStore.personalOrganizationsSince(since);
    });

    /** Run once a personal organization exists; the hourly reconcile sends any it missed. */
    const queueTrial = Effect.fn("BillingPlan.queueTrial")(function* (
      organizationId: OrganizationId,
    ) {
      yield* outbox.enqueue(BillingTrialJob, {
        ...newTrialJobOf(organizationId),
        organizationId: null,
        payload: BillingTrial.make({ organizationId }),
      });
    });

    /**
     * Pro without a card, as a Polar subscription in its trial, for a personal organization in its
     * trial window that has none; then recorded, so the plan changes at once. Polar refuses a
     * customer who had a trial, so sending it again starts nothing and only records it.
     */
    const startTrial = Effect.fn("BillingPlan.startTrial")(function* (
      organizationId: OrganizationId,
    ) {
      if ((yield* currentSubscription(organizationId)) !== null) return;
      const candidate = (yield* trialCandidates).find(
        (each) => each.organizationId === organizationId,
      );
      if (candidate === undefined) return;
      const catalog = yield* polar.catalog;
      const proProduct = catalog.find(
        (product) =>
          product.plan === Plans.Pro && product.period === "month" && Option.isSome(product.offer),
      );
      if (proProduct === undefined) {
        return yield* Effect.logWarning("No Pro product is on sale, so no trial started", {
          organizationId,
        });
      }
      const started = yield* polar
        .startTrial({ organizationId, email: candidate.email, productId: proProduct.productId })
        .pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.failure === "rejected",
            (error) =>
              Effect.logInfo("Polar started no trial", {
                organizationId,
                message: error.message,
              }).pipe(Effect.as(false)),
          ),
        );
      // Polar's customer state lags the subscription just made by a second or two. One it still
      // doesn't list fails the job, whose retry is refused the trial (409) and syncs again.
      const recordedSubscription = yield* syncSubscription(organizationId).pipe(
        Effect.andThen(currentSubscription(organizationId)),
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          times: TRIAL_LISTED_CHECKS,
          until: (subscription) => subscription !== null || !started,
        }),
      );
      if (started && recordedSubscription === null) {
        return yield* Effect.die(new Error("Polar doesn't list the new trial yet."));
      }
    });

    /** For an organization being deleted: its customer at Polar, and then its recorded plan. */
    const forgetCustomer = Effect.fn("BillingPlan.forgetCustomer")(function* (
      organizationId: OrganizationId,
    ) {
      yield* polar.deleteCustomer(organizationId);
      yield* database
        .delete(subscriptions)
        .where(eq(subscriptions.organizationId, organizationId))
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
      shownPlanOf,
      allowRunningSandbox,
      allowRepository,
      includes,
      allowFeature,
      memberRefusal,
      syncSubscription,
      trialCandidates,
      queueTrial,
      startTrial,
      recordedOrganizations,
      forgetCustomer,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Polar.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(Database.layer),
  );
}
