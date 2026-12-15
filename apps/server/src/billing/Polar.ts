import * as PolarSdk from "@distilled.cloud/polar";
import {
  BillingPeriod,
  OrganizationId,
  PaidPlan,
  type PlanOffer,
  SubscriptionStatus,
} from "@sbx/contract";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { cachedSettled } from "../cache/settledCache.ts";
import { externalCalls, makeCircuitBreaker } from "../external/calls.ts";
import { PolarError } from "./errors.ts";

const API_BASE_URLS = {
  production: PolarSdk.DEFAULT_API_BASE_URL,
  sandbox: "https://sandbox-api.polar.sh",
};

/** sbx doesn't start without these: every organization is on a plan, so billing is never off. */
const PolarConfig = Config.all({
  accessToken: Config.Redacted("SBX_POLAR_ACCESS_TOKEN"),
  environment: Config.Literals(Record.keys(API_BASE_URLS), "SBX_POLAR_ENVIRONMENT").pipe(
    Config.withDefault("production"),
  ),
  /** The webhook endpoint's secret; locally, `polar webhook listen --print-secret`. */
  webhookSecret: Config.Redacted("SBX_POLAR_WEBHOOK_SECRET"),
});

/**
 * A product sbx sells, managed in Polar's dashboard: `metadata.plan` names its plan and its
 * interval the billing period. Products without them are someone else's and are skipped.
 */
const PlanProduct = Schema.Struct({
  id: Schema.String,
  is_archived: Schema.Boolean,
  recurring_interval: BillingPeriod,
  metadata: Schema.Struct({ plan: PaidPlan }),
  prices: Schema.Array(
    Schema.Struct({
      amount_type: Schema.String,
      is_archived: Schema.Boolean,
      price_amount: Schema.optional(Schema.Int),
      price_currency: Schema.String,
    }),
  ),
});
type PlanProduct = typeof PlanProduct.Type;

export interface CatalogProduct {
  readonly productId: string;
  readonly plan: PaidPlan;
  readonly period: BillingPeriod;
  /** None for an archived product, which still names the plan of the subscriptions on it. */
  readonly offer: Option.Option<PlanOffer>;
}

const catalogProductOf = (planProduct: PlanProduct): CatalogProduct => {
  const plan = planProduct.metadata.plan;
  const period = planProduct.recurring_interval;
  const fixedPrice = planProduct.prices.find(
    (price) => price.amount_type === "fixed" && !price.is_archived,
  );
  let offer = Option.none<PlanOffer>();
  if (!planProduct.is_archived && fixedPrice?.price_amount !== undefined) {
    offer = Option.some({
      plan,
      period,
      amount: fixedPrice.price_amount,
      currency: fixedPrice.price_currency,
    });
  }
  return { productId: planProduct.id, plan, period, offer };
};

/** What sbx reads of a customer: at most one subscription, since the organization allows one. */
const CustomerState = Schema.Struct({
  active_subscriptions: Schema.Array(
    Schema.Struct({
      product_id: Schema.String,
      status: SubscriptionStatus,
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
    const httpClient = yield* HttpClient.HttpClient;
    const circuitBreaker = yield* makeCircuitBreaker("Polar");

    const asPolarCall = externalCalls({
      name: "Polar",
      context: Context.make(HttpClient.HttpClient, httpClient).pipe(
        Context.add(
          PolarSdk.Credentials,
          Effect.succeed({
            apiKey: polarConfig.accessToken,
            apiBaseUrl: API_BASE_URLS[polarConfig.environment],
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

    const subscribedOrganizations = PolarSdk.customersList.items({ active: true, limit: 100 }).pipe(
      Stream.runCollect,
      asPolarCall("subscribedOrganizations"),
      Effect.map((customers) =>
        customers.flatMap((customer) =>
          Option.toArray(Schema.decodeUnknownOption(OrganizationId)(customer.external_id)),
        ),
      ),
    );

    const createCheckout = (checkout: {
      readonly productId: string;
      readonly organizationId: OrganizationId;
      readonly successUrl: string;
      readonly returnUrl: string;
    }) =>
      PolarSdk.checkoutsCreate({
        body: {
          products: [checkout.productId],
          external_customer_id: checkout.organizationId,
          success_url: checkout.successUrl,
          return_url: checkout.returnUrl,
        },
      }).pipe(
        Effect.map(({ url }) => url),
        asPolarCall("createCheckout"),
      );

    const createPortalSession = (organizationId: OrganizationId, returnUrl: string) =>
      PolarSdk.customerSessionsCreate({
        body: { external_customer_id: organizationId, return_url: returnUrl },
      }).pipe(
        Effect.map((customerSession) => customerSession.customer_portal_url),
        asPolarCall("createPortalSession"),
      );

    return {
      catalog,
      customerState,
      subscribedOrganizations,
      createCheckout,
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
