import * as PolarSdk from "@distilled.cloud/polar";
import * as PgClient from "@effect/sql-pg/PgClient";
import { OrganizationId, UserId } from "@sbx/contract";
import { AuthStore } from "@sbx/server/auth/AuthStore";
import { BillingPlan } from "@sbx/server/billing/BillingPlan";
import { Polar } from "@sbx/server/billing/Polar";
import { Database } from "@sbx/server/database/Database";
import { Outbox } from "@sbx/server/outbox/Outbox";
import { InfisicalError } from "@sbx/server/secret/errors";
import { SecretStore } from "@sbx/server/secret/SecretStore";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlConnection from "effect/sql/SqlConnection";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

/**
 * What the billing oracles share: one organization's world as Polar, sbx's tables and the secret
 * store hold it, and the real `BillingPlan` and `Polar` services run over it on a test clock. Polar
 * is faked at its HTTP API, with answers typed by distilled's SDK, so `Polar.ts` decodes them as it
 * decodes Polar's. The `subscriptions` table is faked at the SQL connection, so Drizzle's statements
 * run as written. It registers no tests.
 */

export const ORGANIZATION_ID = Schema.decodeSync(OrganizationId)(
  "organization_01kq0b11100000000000000000",
);
export const OWNER_USER_ID = Schema.decodeSync(UserId)("user_01kq0b11100000000000000000");
export const OWNER_EMAIL = "owner@example.com";
const TEAM_NAME = "Acme";

/** The instant every history starts at: Polar's dates are counted in days from it. */
const NOW_MILLISECONDS = Date.UTC(2026, 11, 24, 12);
const DAY_MILLISECONDS = 86_400_000;

export const daysFromNow = (days: number) => new Date(NOW_MILLISECONDS + days * DAY_MILLISECONDS);

/**
 * sbx's products in Polar, as its dashboard holds them: one per plan and period with
 * `metadata.sbx_plan`, an archived Pro product that older subscriptions are still on, and a product
 * of someone else's without the metadata.
 */
export const PRODUCTS = [
  {
    id: "product-pro-month",
    plan: "pro",
    period: "month",
    archived: false,
    seatBased: false,
    amount: 799,
  },
  {
    id: "product-pro-year",
    plan: "pro",
    period: "year",
    archived: false,
    seatBased: false,
    amount: 7990,
  },
  {
    id: "product-team-month",
    plan: "team",
    period: "month",
    archived: false,
    seatBased: true,
    amount: 1299,
  },
  {
    id: "product-team-year",
    plan: "team",
    period: "year",
    archived: false,
    seatBased: true,
    amount: 12990,
  },
  {
    id: "product-pro-month-old",
    plan: "pro",
    period: "month",
    archived: true,
    seatBased: false,
    amount: 699,
  },
  {
    id: "product-foreign",
    plan: null,
    period: "month",
    archived: false,
    seatBased: false,
    amount: 100,
  },
] as const;
export type ProductSpec = (typeof PRODUCTS)[number];
export type ProductId = ProductSpec["id"];

export type SubscriptionSpec = {
  readonly productId: ProductId;
  readonly status: "active" | "trialing";
  readonly seats: number | null;
  /** When the current period ends, in days from the start. */
  readonly periodEndDays: number;
  readonly cancelAtPeriodEnd: boolean;
  /** A team's checkout's metadata, copied to its subscription: the team to create. */
  readonly namesTeam: boolean;
};

/** None: Polar has no customer for the organization. */
export type CustomerSpec = null | { readonly subscriptions: ReadonlyArray<SubscriptionSpec> };

export type OrganizationKind = "personal" | "team" | "absent";

export type OrganizationSpec = {
  readonly kind: OrganizationKind;
  /** Whether the person a team's checkout names still has an account. */
  readonly ownerExists: boolean;
  readonly createdDaysAgo: number;
  readonly members: number;
};

/** What Polar answers when the trial job asks it to create a subscription. */
export type TrialAnswer = "creates" | "refuses";

export type StoredRow = {
  readonly plan: string;
  readonly period: string;
  readonly status: string;
  readonly seats: number | null;
  readonly currentPeriodEnd: string;
  readonly cancelAtPeriodEnd: boolean;
};

export type BillingWorld = {
  customer: CustomerSpec;
  /** Customers Polar holds for organizations sbx doesn't have yet, by external id. */
  newCustomers: Array<string>;
  organization: { readonly personal: boolean; readonly createdAt: Date; members: number } | null;
  ownerExists: boolean;
  storedSubscription: StoredRow | null;
  folders: Array<string>;
  /** The order things happened in, for the laws about locking and about calling Polar. */
  events: Array<string>;
  trialAnswer: TrialAnswer;
  /** How long after making a trial Polar's customer state lists it. */
  trialListedAfterSeconds: number;
  /** When Polar's customer state lists the trial it made; null once it does, or without one. */
  trialListedAt: number | null;
  /** The organization's own trial job is stored and hasn't finished. */
  trialJobUnfinished: boolean;
  /** Runs once, after the first read of the outbox or of the subscription: a job that ends then. */
  afterFirstRead: (() => void) | null;
  /** The products Polar lists: all of them, unless a history takes one off sale. */
  catalog: ReadonlyArray<ProductSpec>;
  /** Which of Polar's environments sbx is configured for, and each request's host and version. */
  polarEnvironment: "production" | "sandbox";
  polarRequests: Array<{ readonly host: string; readonly version: string }>;
  /** What the sandbox and repository stores count for the organization. */
  runningSandboxes: number;
  repositories: number;
  seatPricing: SeatPricing;
};

export const makeWorld = (
  organizationSpec: OrganizationSpec,
  customerSpec: CustomerSpec,
): BillingWorld => {
  let organization: BillingWorld["organization"] = null;
  if (organizationSpec.kind !== "absent") {
    organization = {
      personal: organizationSpec.kind === "personal",
      createdAt: daysFromNow(-organizationSpec.createdDaysAgo),
      members: organizationSpec.members,
    };
  }
  return {
    customer: customerSpec,
    newCustomers: [],
    organization,
    ownerExists: organizationSpec.ownerExists,
    storedSubscription: null,
    folders: [],
    events: [],
    trialAnswer: "creates",
    trialListedAfterSeconds: 0,
    trialListedAt: null,
    trialJobUnfinished: false,
    afterFirstRead: null,
    catalog: PRODUCTS,
    polarEnvironment: "production",
    polarRequests: [],
    runningSandboxes: 0,
    repositories: 0,
    seatPricing: "three included",
  };
};

// --- Polar, at its HTTP API ---

const POLAR_ORGANIZATION = "polar-organization";
const STAMP = new Date(NOW_MILLISECONDS).toISOString();

const fixedPrice = (productSpec: ProductSpec): PolarSdk.ProductPriceFixed => ({
  created_at: STAMP,
  modified_at: null,
  id: `${productSpec.id}-fixed`,
  source: "catalog",
  amount_type: "fixed",
  price_currency: "usd",
  tax_behavior: null,
  is_archived: false,
  product_id: productSpec.id,
  price_amount: productSpec.amount,
});

/**
 * How Team's seats are priced in Polar's dashboard: three seats in the fixed price then $5 each (as
 * sold), one included, every seat at one rate (volume), or a graduated price whose first tier costs.
 */
export const SEAT_PRICINGS = [
  "three included",
  "one included",
  "volume",
  "paid first tier",
] as const;
export type SeatPricing = (typeof SEAT_PRICINGS)[number];

const SEAT_TIERS: { readonly [Pricing in SeatPricing]: PolarSdk.Tiers } = {
  "three included": {
    type: "graduated",
    tiers: [
      { bound: 3, unit_amount: "0" },
      { bound: null, unit_amount: "500" },
    ],
  },
  "one included": {
    type: "graduated",
    tiers: [
      { bound: 1, unit_amount: "0" },
      { bound: null, unit_amount: "500" },
    ],
  },
  volume: { type: "volume", tiers: [{ bound: null, unit_amount: "450" }] },
  "paid first tier": {
    type: "graduated",
    tiers: [
      { bound: 3, unit_amount: "400" },
      { bound: null, unit_amount: "500" },
    ],
  },
};

const seatPrice = (
  productSpec: ProductSpec,
  seatPricing: SeatPricing,
): PolarSdk.ProductPriceSeatBased => ({
  created_at: STAMP,
  modified_at: null,
  id: `${productSpec.id}-seats`,
  source: "catalog",
  amount_type: "seat_based",
  price_currency: "usd",
  tax_behavior: null,
  is_archived: false,
  product_id: productSpec.id,
  tiers: SEAT_TIERS[seatPricing],
  minimum_units: 1,
  maximum_units: null,
});

const pricesOf = (
  productSpec: ProductSpec,
  seatPricing: SeatPricing = "three included",
): Array<PolarSdk.ProductPrice> => {
  if (productSpec.seatBased) return [fixedPrice(productSpec), seatPrice(productSpec, seatPricing)];
  return [fixedPrice(productSpec)];
};

const metadataOf = (productSpec: ProductSpec): PolarSdk.MetadataOutputType => {
  if (productSpec.plan === null) return { vendor: "someone else" };
  return { sbx_plan: productSpec.plan };
};

const productJson = (
  productSpec: ProductSpec,
  seatPricing: SeatPricing = "three included",
): PolarSdk.Product => ({
  id: productSpec.id,
  created_at: STAMP,
  modified_at: null,
  trial_interval: null,
  trial_interval_count: null,
  name: productSpec.id,
  description: null,
  visibility: "public",
  recurring_interval: productSpec.period,
  recurring_interval_count: 1,
  meter_interval: null,
  meter_interval_count: null,
  is_recurring: true,
  is_archived: productSpec.archived,
  organization_id: POLAR_ORGANIZATION,
  trial_payment_setup_required: false,
  catalog_id: null,
  is_current: true,
  external_id: null,
  metadata: metadataOf(productSpec),
  is_deletable: false,
  prices: pricesOf(productSpec, seatPricing),
  benefits: [],
  medias: [],
  attached_custom_fields: [],
});

const productSpecOf = (productId: ProductId) => {
  const productSpec = PRODUCTS.find((each) => each.id === productId);
  if (productSpec === undefined) throw new Error(`No product ${productId}`);
  return productSpec;
};

const subscriptionMetadataOf = (
  subscriptionSpec: SubscriptionSpec,
): PolarSdk.MetadataOutputType => {
  if (!subscriptionSpec.namesTeam) return {};
  return { sbx_team_name: TEAM_NAME, sbx_team_owner_user_id: OWNER_USER_ID };
};

const customerStateSubscriptionJson = (
  subscriptionSpec: SubscriptionSpec,
  index: number,
): PolarSdk.CustomerStateSubscription => ({
  id: `subscription-${index}`,
  created_at: STAMP,
  modified_at: null,
  metadata: subscriptionMetadataOf(subscriptionSpec),
  status: subscriptionSpec.status,
  amount: 799,
  currency: "usd",
  recurring_interval: productSpecOf(subscriptionSpec.productId).period,
  current_period_start: STAMP,
  current_period_end: daysFromNow(subscriptionSpec.periodEndDays).toISOString(),
  trial_start: null,
  trial_end: null,
  cancel_at_period_end: subscriptionSpec.cancelAtPeriodEnd,
  canceled_at: null,
  started_at: STAMP,
  ends_at: null,
  product_id: subscriptionSpec.productId,
  external_product_id: null,
  discount_id: null,
  seats: subscriptionSpec.seats,
  units: null,
  meters: [],
});

const customerJson = (): PolarSdk.CustomerIndividual => ({
  id: "polar-customer",
  created_at: STAMP,
  modified_at: null,
  metadata: {},
  external_id: ORGANIZATION_ID,
  email: OWNER_EMAIL,
  email_verified: false,
  type: "individual",
  name: null,
  billing_name: null,
  billing_address: null,
  tax_id: null,
  organization_id: POLAR_ORGANIZATION,
  deleted_at: null,
  first_user_event_at: null,
  avatar_url: null,
});

const customerStateJson = (
  customerSpec: NonNullable<CustomerSpec>,
): PolarSdk.CustomerStateIndividual => ({
  ...customerJson(),
  active_subscriptions: customerSpec.subscriptions.map(customerStateSubscriptionJson),
  granted_benefits: [],
  active_meters: [],
});

/** A trial as Polar makes it: Pro by the month, trialing for 7 days. */
export const TRIAL_SUBSCRIPTION: SubscriptionSpec = {
  productId: "product-pro-month",
  status: "trialing",
  seats: null,
  periodEndDays: 7,
  cancelAtPeriodEnd: false,
  namesTeam: false,
};

const createdSubscriptionJson = (): PolarSdk.Subscription => {
  const productSpec = productSpecOf(TRIAL_SUBSCRIPTION.productId);
  const { type: _type, email: _email, ...customer } = customerJson();
  return {
    created_at: STAMP,
    modified_at: null,
    id: "subscription-trial",
    amount: 799,
    currency: "usd",
    recurring_interval: productSpec.period,
    recurring_interval_count: 1,
    status: "trialing",
    current_period_start: STAMP,
    current_period_end: daysFromNow(TRIAL_SUBSCRIPTION.periodEndDays).toISOString(),
    current_meter_period_start: null,
    current_meter_period_end: null,
    trial_start: STAMP,
    trial_end: daysFromNow(TRIAL_SUBSCRIPTION.periodEndDays).toISOString(),
    cancel_at_period_end: false,
    canceled_at: null,
    started_at: STAMP,
    ends_at: null,
    ended_at: null,
    pause_at_period_end: false,
    paused_at: null,
    resumes_at: null,
    customer_id: "polar-customer",
    product_id: productSpec.id,
    discount_id: null,
    checkout_id: null,
    seats: null,
    units: null,
    customer_cancellation_reason: null,
    customer_cancellation_comment: null,
    metadata: {},
    customer: { ...customer, type: "individual", email: OWNER_EMAIL },
    product: productJson(productSpec),
    discount: null,
    prices: pricesOf(productSpec),
    meters: [],
    pending_update: null,
  };
};

const jsonResponse = (request: HttpClientRequest.HttpClientRequest, status: number, body: object) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

/** Polar's two environments, whose access tokens work only at their own API. */
export const POLAR_HOSTS = { production: "api.polar.sh", sandbox: "sandbox-api.polar.sh" } as const;

const answerPolar = (
  billingWorld: BillingWorld,
  request: HttpClientRequest.HttpClientRequest,
  url: URL,
  now: number,
) => {
  if (billingWorld.trialListedAt !== null && now >= billingWorld.trialListedAt) {
    billingWorld.customer = { subscriptions: [TRIAL_SUBSCRIPTION] };
    billingWorld.trialListedAt = null;
  }
  const version = request.headers["polar-version"] ?? "none";
  billingWorld.polarRequests.push({ host: url.host, version });
  if (url.host !== POLAR_HOSTS[billingWorld.polarEnvironment]) {
    return jsonResponse(request, 401, { error: "Unauthorized", detail: "another environment" });
  }
  if (version !== "2027-01") {
    return jsonResponse(request, 400, { error: "BadRequest", detail: "another API version" });
  }
  const route = `${request.method} ${url.pathname}`;
  if (route === `GET /v1/customers/external/${ORGANIZATION_ID}/state`) {
    if (billingWorld.customer === null) {
      return jsonResponse(request, 404, { error: "ResourceNotFound", detail: "Not found" });
    }
    return jsonResponse(request, 200, customerStateJson(billingWorld.customer));
  }
  if (route === "GET /v1/products/") {
    const productList: PolarSdk.ListResourceProduct = {
      items: billingWorld.catalog.map((productSpec) =>
        productJson(productSpec, billingWorld.seatPricing),
      ),
      pagination: { total_count: billingWorld.catalog.length, max_page: 1 },
    };
    return jsonResponse(request, 200, productList);
  }
  if (route === "POST /v1/customers/") {
    return createCustomer(billingWorld, request);
  }
  if (route === "POST /v1/subscriptions/") {
    billingWorld.events.push(`start trial on ${productIdOf(request)}`);
    // Polar allows one subscription per customer, and a trial only to a customer who had none.
    const subscribed =
      billingWorld.trialListedAt !== null || (billingWorld.customer?.subscriptions.length ?? 0) > 0;
    if (subscribed || billingWorld.trialAnswer === "refuses") {
      return jsonResponse(request, 409, {
        error: "AlreadyActiveSubscriptionError",
        detail: "The customer had a trial.",
      });
    }
    billingWorld.trialListedAt = now + billingWorld.trialListedAfterSeconds * 1000;
    return jsonResponse(request, 201, createdSubscriptionJson());
  }
  if (route === "POST /v1/checkouts/") {
    billingWorld.events.push(`checkout ${checkoutOf(billingWorld, bodyText(request))}`);
    return jsonResponse(request, 201, checkoutJson());
  }
  if (route.startsWith("PATCH /v1/subscriptions/")) {
    const seatChange = Schema.decodeOption(SeatChangeBody)(bodyText(request));
    if (Option.isNone(seatChange)) return jsonResponse(request, 422, { error: "Unprocessable" });
    const subscriptionId = url.pathname.slice("/v1/subscriptions/".length);
    billingWorld.events.push(
      `change ${subscriptionId} to ${seatChange.value.seats} seats, ${seatChange.value.proration_behavior}`,
    );
    const { customer } = billingWorld;
    if (customer !== null) {
      billingWorld.customer = {
        subscriptions: customer.subscriptions.map((subscriptionSpec) => ({
          ...subscriptionSpec,
          seats: seatChange.value.seats,
        })),
      };
    }
    return jsonResponse(request, 200, createdSubscriptionJson());
  }
  if (route === "POST /v1/customer-sessions/") {
    billingWorld.events.push("portal session");
    return jsonResponse(request, 201, customerSessionJson());
  }
  return jsonResponse(request, 404, { error: "ResourceNotFound", detail: route });
};

const CreatedSubscription = Schema.fromJsonString(Schema.Struct({ product_id: Schema.String }));

const SeatChangeBody = Schema.fromJsonString(
  Schema.Struct({ seats: Schema.Int, proration_behavior: Schema.String }),
);

const CheckoutBody = Schema.fromJsonString(
  Schema.Struct({
    products: Schema.Array(Schema.String),
    external_customer_id: Schema.String,
    seats: Schema.optional(Schema.NullOr(Schema.Int)),
    metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    allow_trial: Schema.optional(Schema.Boolean),
  }),
);

const CustomerBody = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.optional(Schema.Literals(["individual", "team"])),
    external_id: Schema.String,
    email: Schema.optional(Schema.String),
    owner: Schema.optional(Schema.Struct({ email: Schema.String })),
  }),
);

/**
 * Polar keeps one customer per email address and per external id. Only a team's customer may have
 * no address of its own, and then needs an owner with one.
 */
const createCustomer = (
  billingWorld: BillingWorld,
  request: HttpClientRequest.HttpClientRequest,
) => {
  const customer = Schema.decodeOption(CustomerBody)(bodyText(request));
  if (Option.isNone(customer)) return jsonResponse(request, 422, { error: "Unprocessable" });
  const { type, external_id: externalId, email, owner } = customer.value;
  const reachable =
    email === OWNER_EMAIL ||
    (type === "team" && email === undefined && owner?.email === OWNER_EMAIL);
  const emailTaken = email !== undefined && billingWorld.customer !== null;
  if (!reachable || emailTaken) return jsonResponse(request, 422, { error: "Unprocessable" });
  billingWorld.events.push("create customer");
  if (externalId === ORGANIZATION_ID) billingWorld.customer = { subscriptions: [] };
  if (externalId !== ORGANIZATION_ID) billingWorld.newCustomers.push(externalId);
  return jsonResponse(request, 201, customerJson());
};

/**
 * Whose customer the checkout's subscription lands on, as Polar picks it: the one with the external
 * id, else the one that already has the buyer's email address, else a new one.
 */
const payingCustomerOf = (billingWorld: BillingWorld, externalId: string) => {
  if (externalId === ORGANIZATION_ID) return "this organization";
  if (billingWorld.newCustomers.includes(externalId)) return "a new organization";
  if (billingWorld.customer !== null) return "this organization";
  return "a new organization";
};

/** What the checkout asks for, in a line, and which customer pays it. */
const checkoutOf = (billingWorld: BillingWorld, body: string) => {
  const checkout = Schema.decodeOption(CheckoutBody)(body);
  if (Option.isNone(checkout)) return "with an unreadable body";
  const {
    products,
    external_customer_id: customerId,
    seats,
    metadata,
    allow_trial,
  } = checkout.value;
  return JSON.stringify({
    products,
    customer: payingCustomerOf(billingWorld, customerId),
    seats: seats ?? null,
    metadata: metadata ?? null,
    allowTrial: allow_trial ?? null,
  });
};

const bodyText = (request: HttpClientRequest.HttpClientRequest) => {
  if (!(request.body instanceof HttpBody.Uint8Array)) return "";
  return new TextDecoder().decode(request.body.body);
};

const checkoutJson = (): Omit<PolarSdk.Checkout, "client_secret"> & {
  readonly client_secret: string;
} => {
  const productSpec = productSpecOf("product-team-month");
  return {
    id: "checkout",
    created_at: STAMP,
    modified_at: null,
    payment_processor: "stripe",
    status: "open",
    client_secret: "checkout-secret",
    url: CHECKOUT_URL,
    expires_at: STAMP,
    success_url: "https://sbx.example/settings/billing?checkout=succeeded",
    return_url: null,
    embed_origin: null,
    amount: 1299,
    units: null,
    min_units: null,
    max_units: null,
    discount_amount: 0,
    net_amount: 1299,
    tax_amount: null,
    tax_behavior: null,
    total_amount: 1299,
    currency: "usd",
    allow_trial: false,
    active_trial_interval: null,
    active_trial_interval_count: null,
    trial_end: null,
    organization_id: POLAR_ORGANIZATION,
    product_id: productSpec.id,
    discount_id: null,
    allow_discount_codes: true,
    require_billing_address: false,
    is_discount_applicable: true,
    is_free_product_price: false,
    is_payment_required: true,
    is_payment_setup_required: true,
    is_payment_form_required: true,
    customer_id: null,
    is_business_customer: false,
    customer_name: null,
    customer_email: null,
    customer_ip_address: null,
    customer_billing_name: null,
    customer_billing_address: null,
    customer_tax_id: null,
    payment_method_type: null,
    payment_processor_metadata: {},
    billing_address_fields: {
      country: "required",
      state: "optional",
      city: "optional",
      postal_code: "optional",
      line1: "optional",
      line2: "optional",
    },
    trial_interval: null,
    trial_interval_count: null,
    metadata: {},
    external_customer_id: ORGANIZATION_ID,
    products: [],
    product: null,
    product_price: null,
    prices: null,
    discount: null,
    subscription_id: null,
    attached_custom_fields: null,
    customer_metadata: {},
  };
};

const customerSessionJson = (): Omit<PolarSdk.CustomerSession, "token"> & {
  readonly token: string;
} => ({
  created_at: STAMP,
  modified_at: null,
  id: "customer-session",
  token: "session-token",
  expires_at: STAMP,
  return_url: null,
  customer_portal_url: PORTAL_URL,
  customer_id: "polar-customer",
  customer: customerJson(),
});

export const CHECKOUT_URL = "https://polar.example/checkout";
const APP_URL = "https://sbx.example";
export const PORTAL_URL = "https://polar.example/portal";

const productIdOf = (request: HttpClientRequest.HttpClientRequest) => {
  if (!(request.body instanceof HttpBody.Uint8Array)) return "no body";
  const created = Schema.decodeOption(CreatedSubscription)(bodyText(request));
  return Option.match(created, {
    onNone: () => "an unreadable body",
    onSome: (subscription) => subscription.product_id,
  });
};

const polarHttpClient = (billingWorld: BillingWorld) =>
  HttpClient.make((request, url) =>
    Clock.currentTimeMillis.pipe(Effect.map((now) => answerPolar(billingWorld, request, url, now))),
  );

// --- The subscriptions table, at the SQL connection ---

const COLUMNS: { readonly [Column in string]: keyof StoredRow } = {
  plan: "plan",
  period: "period",
  status: "status",
  seats: "seats",
  current_period_end: "currentPeriodEnd",
  cancel_at_period_end: "cancelAtPeriodEnd",
};

const SELECT =
  /^select (.+) from "subscriptions"( where "subscriptions"\."organization_id" = \$1)?$/u;
const DELETE = /^delete from "subscriptions" where "subscriptions"\."organization_id" = \$1$/u;
const INSERT =
  /^insert into "subscriptions" \("id", "organization_id", "plan", "period", "status", "seats", "current_period_end", "cancel_at_period_end", "created_at", "updated_at"\) values \(\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8, default, default\) on conflict \("organization_id"\) do update set "plan" = \$9, "period" = \$10, "status" = \$11, "seats" = \$12, "current_period_end" = \$13, "cancel_at_period_end" = \$14, "updated_at" = \$15$/u;

const textOf = (value: unknown) => {
  if (typeof value !== "string") throw new Error(`Expected text, got ${JSON.stringify(value)}`);
  return value;
};

const seatsOf = (value: unknown) => {
  if (value === null || typeof value === "number") return value;
  throw new Error(`Expected seats, got ${JSON.stringify(value)}`);
};

const valuesOf = (
  columns: string,
  storedSubscription: StoredRow | null,
  organizationMatches: boolean,
) => {
  if (storedSubscription === null || !organizationMatches) return [];
  if (columns === '"organization_id"') return [[ORGANIZATION_ID]];
  return [
    columns.split(", ").map((quoted) => {
      const field = COLUMNS[quoted.replaceAll('"', "")];
      if (field === undefined) throw new Error(`No column ${quoted}`);
      return storedSubscription[field];
    }),
  ];
};

const firstReadDone = (billingWorld: BillingWorld) => {
  const { afterFirstRead } = billingWorld;
  billingWorld.afterFirstRead = null;
  afterFirstRead?.();
};

/** Runs the statements `BillingPlan` sends against one organization's row; any other fails loudly. */
const runStatement = (billingWorld: BillingWorld, sql: string, params: ReadonlyArray<unknown>) => {
  const selected = SELECT.exec(sql);
  if (selected !== null) {
    const columns = selected[1] ?? "";
    const organizationMatches = selected[2] === undefined || params[0] === ORGANIZATION_ID;
    const values = valuesOf(columns, billingWorld.storedSubscription, organizationMatches);
    firstReadDone(billingWorld);
    return values;
  }
  if (DELETE.test(sql)) {
    if (params[0] === ORGANIZATION_ID) billingWorld.storedSubscription = null;
    return [];
  }
  if (INSERT.test(sql)) {
    if (params[1] !== ORGANIZATION_ID) throw new Error("A row for another organization");
    const cancelAtPeriodEnd = params[13];
    if (typeof cancelAtPeriodEnd !== "boolean") throw new Error("cancel_at_period_end");
    billingWorld.storedSubscription = {
      plan: textOf(params[8]),
      period: textOf(params[9]),
      status: textOf(params[10]),
      seats: seatsOf(params[11]),
      currentPeriodEnd: textOf(params[12]),
      cancelAtPeriodEnd,
    };
    return [];
  }
  throw new Error(`The fake subscriptions table can't run: ${sql}`);
};

const fakeConnection = (billingWorld: BillingWorld): SqlConnection.Connection => {
  const answered = (sql: string, params: ReadonlyArray<unknown>) =>
    Effect.sync(() => runStatement(billingWorld, sql, params));
  return {
    execute: (sql, params) => answered(sql, params),
    executeRaw: (sql, params) => answered(sql, params),
    executeStream: () => Stream.empty,
    executeValues: (sql, params) => answered(sql, params),
    executeValuesUnprepared: (sql, params) => answered(sql, params),
    executeUnprepared: (sql, params) => answered(sql, params),
  };
};

const databaseClientLayer = (billingWorld: BillingWorld) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const connection = Effect.succeed(fakeConnection(billingWorld));
      const sqlClient = yield* SqlClient.make({
        driver: "pg",
        acquirer: connection,
        transactionAcquirer: connection,
        compiler: PgClient.makeCompiler(),
        spanAttributes: [],
      });
      const pgClient = Object.assign(sqlClient, {
        [PgClient.TypeId]: PgClient.TypeId,
        config: {},
        json: () => {
          throw new Error("The billing tables hold no JSON");
        },
        listen: () => Effect.die("unused"),
        notify: () => Effect.die("unused"),
        queryTextValues: () => Effect.die("unused"),
        poolStats: Effect.die("unused"),
      });
      return Context.make(PgClient.PgClient, pgClient).pipe(
        Context.add(SqlClient.SqlClient, sqlClient),
      );
    }),
  ).pipe(Layer.provide(Reactivity.layer));

// --- The other stores, in memory ---

const unused = () => Effect.die("not used by billing");

export const authStoreLayer = (billingWorld: BillingWorld) =>
  Layer.succeed(
    AuthStore,
    AuthStore.of({
      changeSlug: unused,
      organizationsOf: unused,
      recordOnboarded: unused,
      organizationName: unused,
      personOf: unused,
      deleteOrganization: unused,
      memberRolesOf: unused,
      removeMember: unused,
      setRole: unused,
      deleteInvitationsOf: unused,
      pendingInvitation: unused,
      memberIdsOf: unused,
      lockOrganization: (organizationId) =>
        Effect.sync(() => {
          billingWorld.events.push(`lock ${organizationId}`);
        }),
      organizationKind: (organizationId) =>
        Effect.sync(() => {
          if (organizationId !== ORGANIZATION_ID || billingWorld.organization === null) {
            return Option.none();
          }
          return Option.some({ personal: billingWorld.organization.personal });
        }),
      personalOrganizationsSince: (since) =>
        Effect.sync(() => {
          const { organization } = billingWorld;
          if (organization === null || !organization.personal) return [];
          if (organization.createdAt.getTime() <= since.getTime()) return [];
          return [{ organizationId: ORGANIZATION_ID, email: OWNER_EMAIL }];
        }),
      countMembers: (organizationId) =>
        Effect.sync(() => {
          if (organizationId !== ORGANIZATION_ID) return 0;
          return billingWorld.organization?.members ?? 0;
        }),
      createPaidTeam: Effect.fnUntraced(function* (team) {
        if (team.ownerUserId !== OWNER_USER_ID || !billingWorld.ownerExists) return false;
        if (billingWorld.organization !== null) return true;
        billingWorld.events.push(`create team ${team.name}`);
        billingWorld.organization = {
          personal: false,
          createdAt: DateTime.toDate(yield* DateTime.now),
          members: 1,
        };
        return true;
      }),
    }),
  );

const secretStoreLayer = (billingWorld: BillingWorld) =>
  Layer.succeed(
    SecretStore,
    SecretStore.of({
      get: unused,
      create: unused,
      update: unused,
      put: unused,
      delete: unused,
      deleteFolder: unused,
      createFolder: (secretPath) => {
        if (billingWorld.folders.includes(secretPath)) {
          return Effect.fail(
            new InfisicalError({
              operation: "createFolder",
              failure: "rejected",
              retryable: false,
              message: "The folder exists.",
            }),
          );
        }
        billingWorld.folders.push(secretPath);
        return Effect.void;
      },
      listNames: unused,
      check: Effect.die("not used by billing"),
    }),
  );

const outboxLayer = (billingWorld: BillingWorld) =>
  Layer.succeed(
    Outbox,
    Outbox.of({
      maxAttempts: 5,
      withTransaction: unused,
      enqueue: (outboxJob, job) =>
        Effect.sync(() => {
          billingWorld.events.push(
            `enqueue ${outboxJob.kind} in ${job.queue} as ${job.deduplicationKey} for ${job.organizationId ?? "nobody"}`,
          );
        }),
      requeue: unused,
      claim: unused,
      inspect: unused,
      start: unused,
      isStarted: unused,
      complete: unused,
      fail: unused,
      runningInstanceOf: unused,
      hasUnfinishedJob: unused,
      isUnfinished: ({ kind }, job) =>
        Effect.sync(() => {
          const unfinished =
            billingWorld.trialJobUnfinished &&
            kind === "BillingTrial" &&
            job.queue === `billing:${ORGANIZATION_ID}` &&
            job.deduplicationKey === `trial:${ORGANIZATION_ID}`;
          firstReadDone(billingWorld);
          return unfinished;
        }),
      prune: unused,
    }),
  );

/** Production is what sbx reads when no environment is set. */
export const configLayer = (billingWorld: BillingWorld) => {
  const polarEnvironment: { SBX_POLAR_ENVIRONMENT?: string } = {};
  if (billingWorld.polarEnvironment === "sandbox")
    polarEnvironment.SBX_POLAR_ENVIRONMENT = "sandbox";
  return ConfigProvider.layer(
    ConfigProvider.fromUnknown({
      SBX_POLAR_ACCESS_TOKEN: "polar-token",
      SBX_POLAR_WEBHOOK_SECRET: "polar-webhook-secret",
      SBX_DATABASE_URL: "postgres://unused",
      BETTER_AUTH_SECRET: "auth-secret",
      BETTER_AUTH_URL: APP_URL,
      SBX_CONTROLLERS_KEY: "controllers-key",
      ...polarEnvironment,
    }),
  );
};

/** The real `Polar` service, at the fake's HTTP API. */
export const polarLayer = (billingWorld: BillingWorld) =>
  Polar.layerNoDeps.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, polarHttpClient(billingWorld))),
    Layer.provide(CircuitBreaker.layerStoreMemory()),
  );

/** The real `BillingPlan` over the world; the services it needs are fakes the code allows. */
export const billingPlanLayer = (billingWorld: BillingWorld) =>
  BillingPlan.layerNoDeps.pipe(
    Layer.provide(polarLayer(billingWorld)),
    Layer.provide(authStoreLayer(billingWorld)),
    Layer.provide(secretStoreLayer(billingWorld)),
    Layer.provide(outboxLayer(billingWorld)),
    Layer.provide(Database.layerNoDeps.pipe(Layer.provide(databaseClientLayer(billingWorld)))),
    Layer.provide(configLayer(billingWorld)),
  );

/** What a run gives when the code under test fails or dies, so the oracle records it. */
export type Crash = {
  readonly crashed: string;
};

export const isCrash = (value: object): value is Crash => "crashed" in value;

/**
 * Runs a program against the world on a test clock set to the start, with no logs. A run that
 * can't build the services or dies gives a `Crash`, which the driver records.
 */
export const runWith = <A, Services, BuildError>(
  program: Effect.Effect<A, never, Services>,
  services: Layer.Layer<Services, BuildError>,
): Promise<A | Crash> =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLISECONDS);
      return yield* program;
    }).pipe(Effect.provide(Layer.mergeAll(services, TestClock.layer(), Logger.layer([])))),
  ).catch((error: unknown) => ({ crashed: String(error) }));

export const runBilling = <A>(
  billingWorld: BillingWorld,
  program: Effect.Effect<A, never, BillingPlan>,
): Promise<A | Crash> => runWith(program, billingPlanLayer(billingWorld));
