import * as PolarSdk from "@distilled.cloud/polar";
import {
  BillingPeriod,
  OrganizationId,
  PaidPlan,
  type PlanOffer,
  SubscriptionStatus,
  UserId,
} from "@sbx/contract";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { cachedSettled } from "../cache/settledCache.ts";
import { externalCalls, makeCircuitBreaker } from "../external/calls.ts";
import { PolarError } from "./errors.ts";

const API_URLS = {
  production: PolarSdk.DEFAULT_API_BASE_URL,
  sandbox: "https://sandbox-api.polar.sh",
};

/**
 * The version of Polar's API sbx is written against. A request without one gets Polar's newest,
 * which changes under sbx (each version becomes the default on its date), and distilled's SDK sends none.
 */
const POLAR_API_VERSION = "2027-01";

/** sbx doesn't start without these: every organization is on a plan, so billing is never off. */
const PolarConfig = Config.all({
  accessToken: Config.Redacted("SBX_POLAR_ACCESS_TOKEN"),
  environment: Config.Literals(Record.keys(API_URLS), "SBX_POLAR_ENVIRONMENT").pipe(
    Config.withDefault("production"),
  ),
  /** The webhook endpoint's secret; locally, `polar webhook listen --print-secret`. */
  webhookSecret: Config.Redacted("SBX_POLAR_WEBHOOK_SECRET"),
});

/**
 * A product sbx sells, managed in Polar's dashboard: `metadata.sbx_plan` names its plan and its
 * interval the billing period. Products without one are someone else's and are skipped.
 */
const PlanProduct = Schema.Struct({
  id: Schema.String,
  is_archived: Schema.Boolean,
  recurring_interval: BillingPeriod,
  metadata: Schema.Struct({ sbx_plan: PaidPlan }),
  prices: Schema.Array(
    Schema.Struct({
      amount_type: Schema.String,
      is_archived: Schema.Boolean,
      price_amount: Schema.optional(Schema.Int),
      price_currency: Schema.String,
      tiers: Schema.optional(
        Schema.Struct({
          type: Schema.Literals(["volume", "graduated"]),
          tiers: Schema.Array(
            Schema.Struct({
              bound: Schema.NullOr(Schema.Int),
              unit_amount: Schema.FiniteFromString,
            }),
          ),
        }),
      ),
    }),
  ),
});
type PlanProduct = typeof PlanProduct.Type;

type CatalogProduct = {
  readonly productId: string;
  readonly plan: PaidPlan;
  readonly period: BillingPeriod;
  /** None for an archived product, which still names the plan of the subscriptions on it. */
  readonly offer: Option.Option<PlanOffer>;
};

type PlanPrice = PlanProduct["prices"][number];

/**
 * Team's seats are a graduated seat price beside its fixed price: a first tier at no charge, the
 * seats the fixed price includes, then the price of each one more. A volume price charges every
 * seat at one rate, so it includes none.
 */
const seatsOf = (seatPrice: PlanPrice | undefined) => {
  const seatTiers = seatPrice?.tiers;
  const [includedTier, paidTier] = seatTiers?.tiers ?? [];
  if (includedTier === undefined) return null;
  if (seatTiers?.type !== "graduated" || includedTier.unit_amount > 0 || paidTier === undefined) {
    return { included: 0, amount: includedTier.unit_amount };
  }
  return { included: includedTier.bound ?? 0, amount: paidTier.unit_amount };
};

const catalogProductOf = (planProduct: PlanProduct): CatalogProduct => {
  const paidPlan = planProduct.metadata.sbx_plan;
  const period = planProduct.recurring_interval;
  const activePrice = (amountType: string) =>
    planProduct.prices.find((price) => price.amount_type === amountType && !price.is_archived);
  const fixedPrice = activePrice("fixed");
  let offer = Option.none<PlanOffer>();
  if (!planProduct.is_archived && fixedPrice?.price_amount !== undefined) {
    offer = Option.some({
      plan: paidPlan,
      period,
      amount: fixedPrice.price_amount,
      currency: fixedPrice.price_currency,
      seats: seatsOf(activePrice("seat_based")),
    });
  }
  return { productId: planProduct.id, plan: paidPlan, period, offer };
};

/** Set on a team's checkout and copied by Polar to its subscription: the team to create. */
export const TeamToCreate = Schema.Struct({
  sbx_team_name: Schema.String,
  sbx_team_owner_user_id: UserId,
});
export type TeamToCreate = typeof TeamToCreate.Type;

/** A team's checkout's `TeamToCreate`, which Polar copies to the subscription; none otherwise. */
const SubscriptionMetadata = Schema.Struct({
  sbx_team_name: Schema.optional(Schema.String),
  sbx_team_owner_user_id: Schema.optional(UserId),
});
export type SubscriptionMetadata = typeof SubscriptionMetadata.Type;

/** What sbx reads of a customer: at most one subscription, since the organization allows one. */
const CustomerState = Schema.Struct({
  active_subscriptions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      product_id: Schema.String,
      status: SubscriptionStatus,
      seats: Schema.NullOr(Schema.Int),
      metadata: SubscriptionMetadata,
      current_period_end: Schema.DateFromString,
      cancel_at_period_end: Schema.Boolean,
    }),
  ),
});

/** How long the products are kept: a price changed in the dashboard shows within this time. */
const CATALOG_TTL = "10 minutes";

/**
 * Polar's API, for sbx's own organization there: an sbx organization is a Polar customer whose
 * external id is the organization's id. Every call has a deadline and goes through Polar's circuit.
 */
export class Polar extends Context.Service<Polar>()("@sbx/server/billing/Polar", {
  make: Effect.gen(function* () {
    const polarConfig = yield* PolarConfig;
    const baseHttpClient = yield* HttpClient.HttpClient;
    const circuitBreaker = yield* makeCircuitBreaker("Polar");

    const asPolarCall = externalCalls({
      name: "Polar",
      context: Context.make(
        HttpClient.HttpClient,
        baseHttpClient.pipe(
          HttpClient.mapRequest(HttpClientRequest.setHeader("polar-version", POLAR_API_VERSION)),
        ),
      ).pipe(
        Context.add(
          PolarSdk.Credentials,
          Effect.succeed({
            apiKey: polarConfig.accessToken,
            apiBaseUrl: API_URLS[polarConfig.environment],
          }),
        ),
      ),
      callGuards: {
        circuitBreaker,
        circuitKey: "polar",
        whenUnauthorized: Effect.logError("Polar refused SBX_POLAR_ACCESS_TOKEN."),
      },
      failWith: (details) => new PolarError(details),
      isOwnError: Schema.is(PolarError),
    });

    const catalog = yield* cachedSettled(
      PolarSdk.productsList.items({ is_recurring: true, limit: 100 }).pipe(
        Stream.runCollect,
        asPolarCall("catalog"),
        Effect.map((products) =>
          products.flatMap((product) =>
            Option.toArray(Schema.decodeUnknownOption(PlanProduct)(product)).map(catalogProductOf),
          ),
        ),
      ),
      (exit) => {
        if (Exit.isSuccess(exit)) return CATALOG_TTL;
        return 0;
      },
    );

    /** None when Polar has no customer for the organization: it never paid. */
    const customerState = Effect.fn("Polar.customerState")(function* (
      organizationId: OrganizationId,
    ) {
      const polarCustomerState = yield* PolarSdk.customersGetStateExternal({
        external_id: organizationId,
      }).pipe(
        asPolarCall("customerState"),
        Effect.asSome,
        Effect.catchIf(
          (error) => error.failure === "not-found",
          () => Effect.succeedNone,
        ),
      );
      if (Option.isNone(polarCustomerState)) return Option.none();
      return Option.some(
        yield* Schema.decodeEffect(CustomerState)(polarCustomerState.value).pipe(Effect.orDie),
      );
    });

    /** Whether Polar still retries a declined card: the customer's state lists no such subscription. */
    const retriesPayment = (organizationId: OrganizationId) =>
      PolarSdk.subscriptionsList({
        external_customer_id: organizationId,
        status: "past_due",
        limit: 1,
      }).pipe(
        Effect.map((pastDueSubscriptions) => pastDueSubscriptions.items.length > 0),
        asPolarCall("retriesPayment"),
      );

    const subscribedOrganizations = PolarSdk.customersList.items({ active: true, limit: 100 }).pipe(
      Stream.runCollect,
      asPolarCall("subscribedOrganizations"),
      Effect.map((customers) =>
        customers.flatMap((customer) =>
          Option.toArray(Schema.decodeUnknownOption(OrganizationId)(customer.external_id)),
        ),
      ),
    );

    /** `teamToCreate` for a team that exists only once this checkout's subscription is paid. */
    const createCheckout = (checkout: {
      readonly productId: string;
      readonly organizationId: OrganizationId;
      readonly seats: number | null;
      readonly teamToCreate: TeamToCreate | null;
      readonly successUrl: string;
      readonly returnUrl: string;
    }) =>
      PolarSdk.checkoutsCreate({
        body: {
          products: [checkout.productId],
          external_customer_id: checkout.organizationId,
          seats: checkout.seats,
          ...(checkout.teamToCreate !== null && { metadata: checkout.teamToCreate }),
          // A checkout is how a person pays; the trial starts without one (`startTrial`).
          allow_trial: false,
          success_url: checkout.successUrl,
          return_url: checkout.returnUrl,
        },
      }).pipe(
        Effect.map(({ url }) => url),
        asPolarCall("createCheckout"),
      );

    /**
     * A team's own customer, before its checkout. A checkout for an unknown external id would land
     * on the customer that has the payer's email address, their personal organization's: Polar
     * keeps one customer per address, so the team's has none, only an owner with one.
     */
    const createTeamCustomer = (organizationId: OrganizationId, ownerEmail: string) =>
      PolarSdk.customersCreate({
        body: { type: "team", external_id: organizationId, owner: { email: ownerEmail } },
      }).pipe(Effect.asVoid, asPolarCall("createTeamCustomer"));

    /**
     * A trial of `productId` with no card, for an organization that has no Polar customer yet or
     * one without a subscription. Polar refuses a customer who already had a trial (409), which
     * fails as `rejected`.
     */
    const startTrial = Effect.fn("Polar.startTrial")(function* (trial: {
      readonly organizationId: OrganizationId;
      readonly email: string;
      readonly productId: string;
    }) {
      if (Option.isNone(yield* customerState(trial.organizationId))) {
        yield* PolarSdk.customersCreate({
          body: { email: trial.email, external_id: trial.organizationId },
        }).pipe(Effect.asVoid, asPolarCall("createCustomer"));
      }
      yield* PolarSdk.subscriptionsCreate({
        body: { product_id: trial.productId, external_customer_id: trial.organizationId },
      }).pipe(Effect.asVoid, asPolarCall("startTrial"));
    });

    const createPortalSession = (organizationId: OrganizationId, returnUrl: string) =>
      PolarSdk.customerSessionsCreate({
        body: { external_customer_id: organizationId, return_url: returnUrl },
      }).pipe(
        Effect.map((customerSession) => customerSession.customer_portal_url),
        asPolarCall("createPortalSession"),
      );

    /** Charged or credited now, prorated; Polar's event then records the new count. */
    const changeSeats = (subscriptionId: string, seats: number) =>
      PolarSdk.subscriptionsUpdate({
        id: subscriptionId,
        body: { seats, proration_behavior: "invoice" },
      }).pipe(Effect.asVoid, asPolarCall("changeSeats"));

    /**
     * The organization's customer, anonymized: Polar cancels its subscriptions at once and keeps
     * no name or address. Nothing when Polar has none under the organization's id, which is logged:
     * a customer with the person's address under another id stays.
     */
    const deleteCustomer = (organizationId: OrganizationId) =>
      PolarSdk.customersDeleteExternal({ external_id: organizationId, anonymize: true }).pipe(
        asPolarCall("deleteCustomer"),
        Effect.andThen(Effect.logInfo("Deleted the customer at Polar", { organizationId })),
        Effect.catchIf(
          (error) => error.failure === "not-found",
          () =>
            Effect.logInfo("Polar has no customer to delete for the organization", {
              organizationId,
            }),
        ),
      );

    return {
      catalog,
      deleteCustomer,
      customerState,
      retriesPayment,
      subscribedOrganizations,
      createTeamCustomer,
      createCheckout,
      startTrial,
      changeSeats,
      createPortalSession,
      webhookSecret: polarConfig.webhookSecret,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(CircuitBreaker.layerStoreMemory()),
  );
}
