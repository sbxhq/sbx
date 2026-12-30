import {
  AlreadySubscribed,
  BillingPeriod,
  BillingPeriods,
  BillingUnavailable,
  newId,
  NoBillingAccount,
  OrganizationId,
  PAID_PLAN_FOR_PERSONAL,
  PaidPlan,
  PLAN_NAMES,
  type PlanOffer,
  type PlanChoice,
  PlanNotForOrganization,
  Plans,
  type SeatChange,
  SeatsNotChangeable,
  type TeamChoice,
  type UserId,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { AuthStore } from "../../auth/AuthStore.ts";

import { Repository } from "../../repository/Repository.ts";
import { SandboxStore } from "../../sandbox/SandboxStore.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import { BillingPlan } from "../BillingPlan.ts";
import type { PolarError } from "../errors.ts";
import { Polar, type TeamToCreate } from "../Polar.ts";

const unavailable = (polarError: PolarError) =>
  new BillingUnavailable({ message: polarError.message });

const PLAN_FOR_OTHER_KIND: { readonly [Name in PaidPlan]: string } = {
  [Plans.Pro]: "Pro is for your personal organization. A team moves to Team.",
  [Plans.Team]:
    "Team is for a team: create one to buy it. Your personal organization moves to Pro.",
};

type TeamToBuy = { readonly teamToCreate: TeamToCreate; readonly ownerEmail: string };
type CheckoutUrls = { readonly successUrl: string; readonly returnUrl: string };

/** Pro before Team, monthly before yearly. */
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
    const authStore = yield* AuthStore;
    const { authUrl } = yield* ServerConfig;

    const settingsUrl = new URL("/settings/billing", authUrl).href;

    const isPersonal = (organizationId: OrganizationId) =>
      authStore.organizationKind(organizationId).pipe(
        Effect.map((organizationKind) =>
          Option.match(organizationKind, {
            onNone: () => false,
            onSome: (kind) => kind.personal,
          }),
        ),
      );

    const overview = Effect.fn("Billing.overview")(function* (organizationId: OrganizationId) {
      const planned = yield* billingPlan.shownPlanOf(organizationId);
      const personal = yield* isPersonal(organizationId);
      // Without Polar the plan still holds; only the offers are missing until it answers.
      const onSale = yield* polar.catalog.pipe(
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
        trialStarting: planned.trialStarting,
        usage: {
          runningSandboxes: yield* sandboxStore.countRunning(organizationId, null),
          repositories: yield* repository.countRepositories(organizationId),
          seats: yield* authStore.countMembers(organizationId),
        },
        subscription: yield* billingPlan.currentSubscription(organizationId),
        offers: onSale.filter((planOffer) => PAID_PLAN_FOR_PERSONAL[planOffer.plan] === personal),
        newTeamOffer:
          onSale.find(
            (planOffer) =>
              planOffer.plan === Plans.Team && planOffer.period === BillingPeriods.Month,
          ) ?? null,
      };
    });

    /** The subscription is recorded from Polar's event, never here. */
    const startCheckout = Effect.fn("Billing.startCheckout")(function* (
      organizationId: OrganizationId,
      planChoice: PlanChoice,
    ) {
      if ((yield* billingPlan.currentSubscription(organizationId)) !== null) {
        return yield* new AlreadySubscribed({
          message: "The organization pays for a plan already. Change it under Manage billing.",
        });
      }
      if (PAID_PLAN_FOR_PERSONAL[planChoice.plan] !== (yield* isPersonal(organizationId))) {
        return yield* new PlanNotForOrganization({
          plan: planChoice.plan,
          message: PLAN_FOR_OTHER_KIND[planChoice.plan],
        });
      }
      const url = yield* checkoutFor(
        planChoice,
        organizationId,
        authStore.countMembers(organizationId),
        null,
        {
          successUrl: new URL("/settings/billing?checkout=succeeded", authUrl).href,
          returnUrl: settingsUrl,
        },
      );
      return { url };
    });

    /**
     * A plan that pays per seat is bought with at least the seats its product includes, and one for
     * each member (`countSeatsTaken`).
     */
    const checkoutFor = Effect.fnUntraced(function* (
      planChoice: PlanChoice,
      organizationId: OrganizationId,
      countSeatsTaken: Effect.Effect<number>,
      teamToBuy: TeamToBuy | null,
      checkoutUrls: CheckoutUrls,
    ) {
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
      const productSeats = Option.getOrNull(catalogProduct.offer)?.seats ?? null;
      let seats: number | null = null;
      if (productSeats !== null) {
        seats = Math.max(productSeats.included, yield* countSeatsTaken, 1);
      }
      if (teamToBuy !== null) {
        yield* polar
          .createTeamCustomer(organizationId, teamToBuy.ownerEmail)
          .pipe(Effect.mapError(unavailable));
      }
      return yield* polar
        .createCheckout({
          productId: catalogProduct.productId,
          organizationId,
          seats,
          teamToCreate: teamToBuy?.teamToCreate ?? null,
          ...checkoutUrls,
        })
        .pipe(Effect.mapError(unavailable));
    });

    /**
     * A team is bought before it exists: the checkout is for an organization id that has no row
     * yet, and the first sync of its paid subscription creates the team, owned by whoever paid. It
     * returns to a page that waits for that and opens the team.
     */
    const startTeamCheckout = Effect.fn("Billing.startTeamCheckout")(function* (
      buyer: { readonly userId: UserId; readonly email: string },
      teamChoice: TeamChoice,
    ) {
      const organizationId = yield* Schema.decodeEffect(OrganizationId)(newId("organization")).pipe(
        Effect.orDie,
      );
      const url = yield* checkoutFor(
        { plan: Plans.Team, period: teamChoice.period },
        organizationId,
        Effect.succeed(1),
        {
          teamToCreate: {
            sbx_team_name: teamChoice.name.trim(),
            sbx_team_owner_user_id: buyer.userId,
          },
          ownerEmail: buyer.email,
        },
        {
          successUrl: new URL(`/teams/${organizationId}`, authUrl).href,
          returnUrl: new URL("/teams/new", authUrl).href,
        },
      );
      return { url };
    });

    /** Never below its members, each one seat; Polar's event records the new count. */
    const changeSeats = Effect.fn("Billing.changeSeats")(function* (
      organizationId: OrganizationId,
      seatChange: SeatChange,
    ) {
      const customerState = yield* polar
        .customerState(organizationId)
        .pipe(Effect.mapError(unavailable));
      const [activeSubscription] = Option.match(customerState, {
        onNone: () => [],
        onSome: (state) => state.active_subscriptions,
      });
      if (activeSubscription === undefined || activeSubscription.seats === null) {
        return yield* new SeatsNotChangeable({
          message: "Only a team on the Team plan pays per seat.",
        });
      }
      const memberCount = yield* authStore.countMembers(organizationId);
      if (seatChange.seats < memberCount) {
        return yield* new SeatsNotChangeable({
          message: `The team has ${memberCount} members, so it needs at least ${memberCount} seats. Remove someone first.`,
        });
      }
      if (seatChange.seats === activeSubscription.seats) return;
      yield* polar
        .changeSeats(activeSubscription.id, seatChange.seats)
        .pipe(Effect.mapError(unavailable));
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

    return { overview, startCheckout, startTeamCheckout, changeSeats, openPortal };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(BillingPlan.layer),
    Layer.provide(Polar.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Repository.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
