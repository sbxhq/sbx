/**
 * This oracle owns what the billing API asks Polar for when a person pays, buys a team, changes
 * seats or opens the portal, and what the overview offers, checked on the calls Polar receives and
 * what `Billing`'s `startCheckout`, `startTeamCheckout`, `changeSeats`, `openPortal` and `overview`
 * answer. It owns `apps/server/src/billing/api/Billing.ts` and `apps/server/src/billing/Polar.ts`.
 *
 * ```ts
 * startCheckout(team with 5 members, { plan: "team", period: "month" }) // → Team's checkout with 5 seats, no trial
 * startTeamCheckout(person, { name: " Acme ", period: "year" })      // → a new customer, metadata { sbx_team_name: "Acme", owner }, 3 seats
 * startCheckout(subscribed, …)                                         // → AlreadySubscribed, and no checkout
 * changeSeats(team with 5 members, { seats: 4 })                       // → SeatsNotChangeable; { seats: 7 } → Polar changes it to 7, invoiced now
 * overview(personal)                                                   // → Pro's offers, monthly first, with their prices; the row unchanged
 * ```
 *
 * A team with five members buys Team, whose price includes three seats: how many seats does the
 * checkout bill? And when Polar's dashboard prices seats by volume instead, does the checkout still
 * bill at least one per member?
 *
 * Three parts decide it. The organization's kind picks its plan (Pro for a personal one, Team for a
 * team). Team's seat price says how many seats the fixed price includes: the bound of a graduated
 * price's free first tier, none for a volume price or a paid first tier. Polar's state, not sbx's
 * row, says which subscription a seat change is for.
 *
 * For every organization without a recorded subscription and every plan of its kind on sale, the
 * checkout is for that plan and period's product, with the organization as the customer, never a
 * trial, and with as many seats as the most of the included seats, its members and one on a plan
 * that pays per seat, none otherwise (Billing.ts: "A plan that pays per seat is bought with at least
 * the seats its product includes, and one for each member"; design.md: "A checkout never grants a
 * trial"). For every team bought, its checkout is for Team's product of that period, for a new
 * organization, naming the trimmed team name and the buyer, with at least one seat and the included
 * ones (design.md, "Teams are bought, not created"). For every checkout refused (already subscribed,
 * a plan of the other kind, a plan not on sale) and every portal for a customer Polar doesn't know,
 * the caller gets that refusal and Polar is asked for nothing. For every seat change, a count below
 * the members or a subscription without seats is refused, the count it has asks nothing, and any
 * other asks Polar to change that subscription's seats, invoiced now (design.md, Seats). For every
 * call here, the `subscriptions` row stays as it was ("written only from the provider's state").
 * For every overview, the offers are the products on sale for the organization's kind, Pro before
 * Team and monthly before yearly, with their price and seat pricing, next to the recorded plan and
 * the organization's usage.
 *
 * The model reads the plan alone. The driver runs the real `Billing`, `BillingPlan` and `Polar` with
 * Polar faked at its HTTP API and the stores in memory, and records the answer, the calls Polar got
 * and the row before and after. Histories vary the kind, members, a recorded subscription, Polar's
 * customer and its seats, products off sale, Team's seat pricing and the call; constructed histories
 * pin each refusal and seat edge.
 *
 * Limits: when several refusals apply, any of them is accepted; their order is not a promise. A
 * refusal's message is copy and is not compared. The checkout's success and return URLs are not
 * compared.
 */
import { Billing } from "@sbx/server/billing/api/Billing";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import { runBillingApi } from "./runBillingApi.ts";
import {
  CHECKOUT_URL,
  type CustomerSpec,
  daysFromNow,
  isCrash,
  makeWorld,
  ORGANIZATION_ID,
  OWNER_EMAIL,
  OWNER_USER_ID,
  PORTAL_URL,
  PRODUCTS,
  SEAT_PRICINGS,
  type SeatPricing,
  type StoredRow,
} from "./billing-harness.ts";

const SALEABLE = [
  "product-pro-month",
  "product-pro-year",
  "product-team-month",
  "product-team-year",
] as const;

const callArbitrary = fc.oneof(
  fc.record({
    kind: fc.constant("checkout"),
    plan: fc.constantFrom("pro", "team"),
    period: fc.constantFrom("month", "year"),
  }),
  fc.record({
    kind: fc.constant("team checkout"),
    name: fc.constantFrom("Acme", "  Acme  ", "Big Team"),
    period: fc.constantFrom("month", "year"),
  }),
  fc.record({ kind: fc.constant("seats"), seats: fc.integer({ min: 0, max: 15 }) }),
  fc.record({ kind: fc.constant("portal") }),
  fc.record({ kind: fc.constant("overview") }),
);

const historyArbitrary = fc.record({
  organization: fc.constantFrom("personal", "team"),
  members: fc.integer({ min: 0, max: 9 }),
  runningSandboxes: fc.integer({ min: 0, max: 12 }),
  repositories: fc.integer({ min: 0, max: 5 }),
  recorded: fc.boolean(),
  trialJobUnfinished: fc.boolean(),
  /** Polar's customer: none, one that paid before, or one paying for Team with seats, or Pro. */
  customer: fc.constantFrom("none", "without a subscription", "team", "pro"),
  customerSeats: fc.integer({ min: 1, max: 12 }),
  offSale: fc.subarray([...SALEABLE]),
  seatPricing: fc.constantFrom(...SEAT_PRICINGS),
  call: callArbitrary,
});
type CheckoutHistory =
  typeof historyArbitrary extends fc.Arbitrary<infer History> ? History : never;

/** design.md, Seats: what the fixed price includes, and each seat's price, by how Polar prices them. */
const SEATS_INCLUDED: { readonly [Pricing in SeatPricing]: { included: number; amount: number } } =
  {
    "three included": { included: 3, amount: 500 },
    "one included": { included: 1, amount: 500 },
    volume: { included: 0, amount: 450 },
    "paid first tier": { included: 0, amount: 400 },
  };

const productOf = (plan: string, period: string) =>
  PRODUCTS.find(
    (productSpec) =>
      productSpec.plan === plan && productSpec.period === period && !productSpec.archived,
  );

const onSale = (checkoutHistory: CheckoutHistory, plan: string, period: string) => {
  const productSpec = productOf(plan, period);
  if (productSpec === undefined) return undefined;
  if (checkoutHistory.offSale.some((productId) => productId === productSpec.id)) return undefined;
  return productSpec;
};

const customerOf = (checkoutHistory: CheckoutHistory): CustomerSpec => {
  if (checkoutHistory.customer === "none") return null;
  if (checkoutHistory.customer === "without a subscription") return { subscriptions: [] };
  const team = checkoutHistory.customer === "team";
  let productId: (typeof SALEABLE)[number] = "product-pro-month";
  let seats: number | null = null;
  if (team) {
    productId = "product-team-month";
    seats = checkoutHistory.customerSeats;
  }
  return {
    subscriptions: [
      {
        productId,
        status: "active",
        seats,
        periodEndDays: 30,
        cancelAtPeriodEnd: false,
        namesTeam: false,
      },
    ],
  };
};

const storedSubscriptionOf = (checkoutHistory: CheckoutHistory): StoredRow | null => {
  if (!checkoutHistory.recorded) return null;
  if (checkoutHistory.organization === "team") {
    return {
      plan: "team",
      period: "month",
      status: "active",
      seats: checkoutHistory.customerSeats,
      currentPeriodEnd: daysFromNow(30).toISOString(),
      cancelAtPeriodEnd: false,
    };
  }
  return {
    plan: "pro",
    period: "year",
    status: "trialing",
    seats: null,
    currentPeriodEnd: daysFromNow(10).toISOString(),
    cancelAtPeriodEnd: true,
  };
};

type Answer = {
  readonly outcome: string;
  readonly url: string | null;
};

type Offer = {
  readonly plan: string;
  readonly period: string;
  readonly amount: number;
  readonly currency: string;
  readonly seats: { readonly included: number; readonly amount: number } | null;
};

type OverviewView = {
  readonly plan: string;
  readonly trialStarting: boolean;
  readonly usage: {
    readonly runningSandboxes: number;
    readonly repositories: number;
    readonly seats: number;
  };
  readonly offers: ReadonlyArray<Offer>;
};

type CheckoutView = {
  readonly answer: Answer;
  readonly polarCalls: ReadonlyArray<string>;
  /** A team's checkout may make its customer first; a refused call makes none. */
  readonly customersCreated: number;
  readonly rowUnchanged: boolean;
  readonly overview: OverviewView | null;
};

/** The model's answer: any of `outcomes` (several refusals can apply), and the calls owed. */
type Expected = {
  readonly outcomes: ReadonlyArray<string>;
  readonly url: string | null;
  readonly polarCalls: ReadonlyArray<string>;
  readonly overview: OverviewView | null;
};

const checkoutCall = (fields: {
  readonly productId: string;
  readonly customer: string;
  readonly seats: number | null;
  readonly metadata: { readonly [Key in string]: string } | null;
}) =>
  `checkout ${JSON.stringify({
    products: [fields.productId],
    customer: fields.customer,
    seats: fields.seats,
    metadata: fields.metadata,
    allowTrial: false,
  })}`;

const refused = (...outcomes: Array<string>): Expected => ({
  outcomes,
  url: null,
  polarCalls: [],
  overview: null,
});

const seatsFor = (checkoutHistory: CheckoutHistory, plan: string, members: number) => {
  if (plan !== "team") return null;
  return Math.max(SEATS_INCLUDED[checkoutHistory.seatPricing].included, members, 1);
};

const modelCheckout = (
  checkoutHistory: CheckoutHistory,
  call: Extract<CheckoutHistory["call"], { kind: "checkout" }>,
): Expected => {
  const refusals: Array<string> = [];
  if (checkoutHistory.recorded) refusals.push("AlreadySubscribed");
  const planOfKind = planOfKindOf(checkoutHistory);
  if (call.plan !== planOfKind) refusals.push("PlanNotForOrganization");
  const productSpec = onSale(checkoutHistory, call.plan, call.period);
  if (productSpec === undefined) refusals.push("BillingUnavailable");
  if (refusals.length > 0 || productSpec === undefined) return refused(...refusals);
  return {
    outcomes: ["succeeded"],
    url: CHECKOUT_URL,
    polarCalls: [
      checkoutCall({
        productId: productSpec.id,
        customer: "this organization",
        seats: seatsFor(checkoutHistory, call.plan, checkoutHistory.members),
        metadata: null,
      }),
    ],
    overview: null,
  };
};

const modelTeamCheckout = (
  checkoutHistory: CheckoutHistory,
  call: Extract<CheckoutHistory["call"], { kind: "team checkout" }>,
): Expected => {
  const productSpec = onSale(checkoutHistory, "team", call.period);
  if (productSpec === undefined) return refused("BillingUnavailable");
  return {
    outcomes: ["succeeded"],
    url: CHECKOUT_URL,
    polarCalls: [
      checkoutCall({
        productId: productSpec.id,
        customer: "a new organization",
        seats: seatsFor(checkoutHistory, "team", 1),
        metadata: { sbx_team_name: call.name.trim(), sbx_team_owner_user_id: OWNER_USER_ID },
      }),
    ],
    overview: null,
  };
};

const modelSeats = (checkoutHistory: CheckoutHistory, seats: number): Expected => {
  const [subscription] = customerOf(checkoutHistory)?.subscriptions ?? [];
  if (subscription === undefined || subscription.seats === null) {
    return refused("SeatsNotChangeable");
  }
  if (seats < checkoutHistory.members) return refused("SeatsNotChangeable");
  if (seats === subscription.seats) {
    return { outcomes: ["succeeded"], url: null, polarCalls: [], overview: null };
  }
  return {
    outcomes: ["succeeded"],
    url: null,
    polarCalls: [`change subscription-0 to ${seats} seats, invoice`],
    overview: null,
  };
};

/** design.md, Billing: Pro is for a personal organization, Team for a team. */
const planOfKindOf = (checkoutHistory: CheckoutHistory) => {
  if (checkoutHistory.organization === "personal") return "pro";
  return "team";
};

const PLAN_ORDER = ["pro", "team"];
const PERIOD_ORDER = ["month", "year"];

const modelOverview = (checkoutHistory: CheckoutHistory): Expected => {
  const planOfKind = planOfKindOf(checkoutHistory);
  const offers = PRODUCTS.filter(
    (productSpec) =>
      productSpec.plan === planOfKind &&
      !productSpec.archived &&
      onSale(checkoutHistory, productSpec.plan, productSpec.period) !== undefined,
  )
    .toSorted(
      (left, right) =>
        PLAN_ORDER.indexOf(left.plan ?? "") * 2 +
        PERIOD_ORDER.indexOf(left.period) -
        (PLAN_ORDER.indexOf(right.plan ?? "") * 2 + PERIOD_ORDER.indexOf(right.period)),
    )
    .map((productSpec) => {
      let seats: Offer["seats"] = null;
      if (productSpec.seatBased) seats = SEATS_INCLUDED[checkoutHistory.seatPricing];
      return {
        plan: productSpec.plan ?? "",
        period: productSpec.period,
        amount: productSpec.amount,
        currency: "usd",
        seats,
      };
    });
  return {
    outcomes: ["succeeded"],
    url: null,
    polarCalls: [],
    overview: {
      plan: storedSubscriptionOf(checkoutHistory)?.plan ?? "free",
      trialStarting:
        checkoutHistory.trialJobUnfinished && storedSubscriptionOf(checkoutHistory) === null,
      usage: {
        runningSandboxes: checkoutHistory.runningSandboxes,
        repositories: checkoutHistory.repositories,
        seats: checkoutHistory.members,
      },
      offers,
    },
  };
};

const model = (checkoutHistory: CheckoutHistory): Expected => {
  const { call } = checkoutHistory;
  if (call.kind === "checkout") return modelCheckout(checkoutHistory, call);
  if (call.kind === "team checkout") return modelTeamCheckout(checkoutHistory, call);
  if (call.kind === "seats") return modelSeats(checkoutHistory, call.seats);
  if (call.kind === "portal") {
    if (customerOf(checkoutHistory) === null) return refused("NoBillingAccount");
    return {
      outcomes: ["succeeded"],
      url: PORTAL_URL,
      polarCalls: ["portal session"],
      overview: null,
    };
  }
  return modelOverview(checkoutHistory);
};

const UrlAnswer = Schema.Struct({ url: Schema.String });

const answerOf = (exit: Exit.Exit<object | undefined, object>): Answer => {
  if (Exit.isFailure(exit)) {
    const refusal = Cause.findErrorOption(exit.cause);
    if (Option.isNone(refusal)) return { outcome: "defect", url: null };
    if ("_tag" in refusal.value && typeof refusal.value._tag === "string") {
      return { outcome: refusal.value._tag, url: null };
    }
    return { outcome: "an untagged error", url: null };
  }
  const withUrl = Schema.decodeUnknownOption(UrlAnswer)(exit.value);
  return { outcome: "succeeded", url: Option.getOrNull(withUrl)?.url ?? null };
};

const driver = async (
  checkoutHistory: CheckoutHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const billingWorld = makeWorld(
    {
      kind: checkoutHistory.organization,
      ownerExists: true,
      createdDaysAgo: 30,
      members: checkoutHistory.members,
    },
    customerOf(checkoutHistory),
  );
  const storedBefore = storedSubscriptionOf(checkoutHistory);
  billingWorld.storedSubscription = storedBefore;
  billingWorld.runningSandboxes = checkoutHistory.runningSandboxes;
  billingWorld.trialJobUnfinished = checkoutHistory.trialJobUnfinished;
  billingWorld.repositories = checkoutHistory.repositories;
  billingWorld.seatPricing = checkoutHistory.seatPricing;
  billingWorld.catalog = PRODUCTS.filter(
    (productSpec) => !checkoutHistory.offSale.some((productId) => productId === productSpec.id),
  );
  const { call } = checkoutHistory;
  const checkoutAnswer = await runBillingApi(
    billingWorld,
    Effect.gen(function* () {
      const billing = yield* Billing;
      let overview: OverviewView | null = null;
      let exit: Exit.Exit<object | undefined, object> = Exit.succeed(undefined);
      if (call.kind === "checkout") {
        exit = yield* Effect.exit(
          billing.startCheckout(ORGANIZATION_ID, { plan: call.plan, period: call.period }),
        );
      }
      if (call.kind === "team checkout") {
        exit = yield* Effect.exit(
          billing.startTeamCheckout(
            { userId: OWNER_USER_ID, email: OWNER_EMAIL },
            { name: call.name, period: call.period },
          ),
        );
      }
      if (call.kind === "seats") {
        exit = yield* Effect.exit(billing.changeSeats(ORGANIZATION_ID, { seats: call.seats }));
      }
      if (call.kind === "portal") exit = yield* Effect.exit(billing.openPortal(ORGANIZATION_ID));
      if (call.kind === "overview") {
        const overviewExit = yield* Effect.exit(billing.overview(ORGANIZATION_ID));
        exit = overviewExit;
        if (Exit.isSuccess(overviewExit)) {
          overview = {
            plan: overviewExit.value.plan,
            trialStarting: overviewExit.value.trialStarting,
            usage: overviewExit.value.usage,
            offers: overviewExit.value.offers,
          };
        }
      }
      return {
        answer: answerOf(exit),
        polarCalls: billingWorld.events.filter(
          (event) =>
            event.startsWith("checkout") ||
            event.startsWith("change") ||
            event === "portal session",
        ),
        customersCreated: billingWorld.events.filter((event) => event === "create customer").length,
        overview,
      };
    }),
  );
  if (isCrash(checkoutAnswer)) {
    observe("crash", checkoutAnswer.crashed);
    return;
  }
  const checkoutView: CheckoutView = {
    answer: checkoutAnswer.answer,
    polarCalls: checkoutAnswer.polarCalls,
    customersCreated: checkoutAnswer.customersCreated,
    rowUnchanged: JSON.stringify(billingWorld.storedSubscription) === JSON.stringify(storedBefore),
    overview: checkoutAnswer.overview,
  };
  observe("billing", checkoutView);
};

const viewOf = (observations: ReadonlyArray<Observation>) =>
  observations.find((observation) => observation.checkpoint === "billing")?.value;

const isCheckoutView = (value: unknown): value is CheckoutView =>
  typeof value === "object" && value !== null && "answer" in value && "polarCalls" in value;

/** The answer, with any refusal the model allows standing for itself. */
const compareAnswer = (
  law: string,
  observations: ReadonlyArray<Observation>,
  expected: Expected,
  fields: (checkoutView: CheckoutView) => object,
  owed: (checkoutView: CheckoutView) => object,
) => {
  const actual = viewOf(observations);
  if (!isCheckoutView(actual)) {
    return differs("billing", law, actual, expected.outcomes, "no answer was recorded") ?? pass;
  }
  return differs("billing", law, fields(actual), owed(actual)) ?? pass;
};

const allowedOutcome = (observedCheckoutView: CheckoutView, expected: Expected) => {
  if (expected.outcomes.includes(observedCheckoutView.answer.outcome)) {
    return observedCheckoutView.answer.outcome;
  }
  return expected.outcomes.join(" or ");
};

const reachedStates = (checkoutHistory: CheckoutHistory) => {
  const states: Array<string> = [];
  const expected = model(checkoutHistory);
  const { call } = checkoutHistory;
  const succeeded = expected.outcomes.includes("succeeded");
  if (call.kind === "checkout" && succeeded && call.plan === "team") {
    const included = SEATS_INCLUDED[checkoutHistory.seatPricing].included;
    if (checkoutHistory.members > included) states.push("more members than included seats");
    if (checkoutHistory.members === 0 && included === 0) states.push("a team checkout of one seat");
  }
  if (call.kind === "checkout" && succeeded && call.plan === "pro") states.push("a Pro checkout");
  if (call.kind === "team checkout" && succeeded) states.push("a team bought");
  if (call.kind === "team checkout" && succeeded && checkoutHistory.customer !== "none") {
    states.push("a team bought by an existing customer");
  }
  if (expected.outcomes.length > 1) states.push("several refusals");
  for (const expectedOutcome of expected.outcomes) {
    if (expectedOutcome !== "succeeded") states.push(`refused: ${expectedOutcome}`);
  }
  if (call.kind === "seats" && succeeded && expected.polarCalls.length === 0) {
    states.push("seats unchanged");
  }
  if (call.kind === "seats" && succeeded && expected.polarCalls.length > 0) {
    states.push("seats changed");
  }
  if (call.kind === "seats" && call.seats < checkoutHistory.members) {
    states.push("seats below the members");
  }
  if (call.kind === "portal" && succeeded) states.push("the portal opened");
  if (call.kind === "overview" && checkoutHistory.organization === "team") {
    states.push("a team's offers");
  }
  if (call.kind === "overview" && checkoutHistory.organization === "personal") {
    states.push("a person's offers");
  }
  if (checkoutHistory.recorded) states.push("a recorded subscription");
  return states;
};

const ALL_STATES = [
  "more members than included seats",
  "a team checkout of one seat",
  "a Pro checkout",
  "a team bought",
  "a team bought by an existing customer",
  "several refusals",
  "refused: AlreadySubscribed",
  "refused: PlanNotForOrganization",
  "refused: BillingUnavailable",
  "refused: SeatsNotChangeable",
  "refused: NoBillingAccount",
  "seats unchanged",
  "seats changed",
  "seats below the members",
  "the portal opened",
  "a team's offers",
  "a person's offers",
  "a recorded subscription",
];

type Constructed = {
  readonly name: string;
  readonly enters: ReadonlyArray<string>;
  readonly build: (checkoutHistory: CheckoutHistory) => CheckoutHistory;
};

const historiesFor = (
  required: ReadonlyArray<string>,
  constructed: ReadonlyArray<Constructed>,
) => ({
  arbitrary: historyArbitrary,
  states: required,
  measured: ALL_STATES.filter((state) => !required.includes(state)),
  runs: 20,
  bases: 2,
  fixedSeeds: [1],
  constructed,
});

const free = (checkoutHistory: CheckoutHistory): CheckoutHistory => ({
  ...checkoutHistory,
  recorded: false,
  offSale: [],
});

const OWNS = ["apps/server/src/billing/api/Billing.ts", "apps/server/src/billing/Polar.ts"];

const corruptView = (
  trace: ReadonlyArray<Observation>,
  corrupt: (checkoutView: CheckoutView) => CheckoutView,
): ReadonlyArray<Observation> =>
  trace.map((observation) => {
    if (observation.checkpoint !== "billing" || !isCheckoutView(observation.value)) {
      return observation;
    }
    return { ...observation, value: corrupt(observation.value) };
  });

oracleProperty({
  id: "billing-checkout/checkout",
  owns: OWNS,
  law: {
    statement:
      "For every organization without a recorded subscription and every plan of its kind on sale, the checkout is for that plan and period's product with the organization as the customer, never a trial, with as many seats as the most of the product's included seats, the organization's members and one on a plan that pays per seat and none otherwise, and the caller gets Polar's checkout URL.",
    authority:
      "Billing.ts, checkoutFor: 'A plan that pays per seat is bought with at least the seats its product includes, and one for each member'. docs/design.md, Seats: 'Every member takes one seat; a team is bought with at least its included seats and one per member'; Billing: 'A checkout never grants a trial (allow_trial: false)'; 'Each sbx organization is one Polar customer, whose external id is the organization's id'. Polar.ts, seatsOf: 'a first tier at no charge, the seats the fixed price includes … A volume price charges every seat at one rate, so it includes none'.",
    limits: "The success and return URLs are not compared.",
  },
  histories: historiesFor(
    ["more members than included seats", "a team checkout of one seat", "a Pro checkout"],
    [
      {
        name: "five members buy Team",
        enters: ["more members than included seats"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "team",
          members: 5,
          seatPricing: "three included",
          call: { kind: "checkout", plan: "team", period: "month" },
        }),
      },
      {
        name: "volume seats for nobody",
        enters: ["a team checkout of one seat"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "team",
          members: 0,
          seatPricing: "volume",
          call: { kind: "checkout", plan: "team", period: "year" },
        }),
      },
      {
        name: "a person buys Pro",
        enters: ["a Pro checkout"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "personal",
          call: { kind: "checkout", plan: "pro", period: "year" },
        }),
      },
    ],
  ),
  model,
  reached: (checkoutHistory) => reachedStates(checkoutHistory),
  driver,
  check: (checkoutHistory, observations, expected) => {
    if (checkoutHistory.call.kind !== "checkout" || !expected.outcomes.includes("succeeded")) {
      return pass;
    }
    return compareAnswer(
      "checkout",
      observations,
      expected,
      (actual) => ({ answer: actual.answer, polarCalls: actual.polarCalls }),
      () => ({
        answer: { outcome: "succeeded", url: expected.url },
        polarCalls: expected.polarCalls,
      }),
    );
  },
  calibrations: [
    {
      name: "only the included seats billed",
      law: "checkout",
      history: { constructed: "five members buy Team" },
      corrupt: (trace) =>
        corruptView(trace, (checkoutView) => ({
          ...checkoutView,
          polarCalls: checkoutView.polarCalls.map((call) => call.replace('"seats":5', '"seats":3')),
        })),
    },
  ],
});

oracleProperty({
  id: "billing-checkout/team-checkout",
  owns: OWNS,
  law: {
    statement:
      "For every team bought while Team is on sale for the chosen period, the checkout is for Team's product of that period with a new organization as the customer, metadata naming the trimmed team name and the buyer, never a trial, with the most of the included seats and one, and the caller gets Polar's checkout URL.",
    authority:
      "docs/design.md, 'Teams are bought, not created': 'a new organization id (no row yet) as the Polar customer's external id; checkout for Team with its included seats, metadata { sbx_team_name, sbx_team_owner_user_id }'. Billing.ts, startTeamCheckout: 'the checkout is for an organization id that has no row yet … owned by whoever paid'.",
    limits: "Which new organization id is chosen is not compared, only that it isn't this one.",
  },
  histories: historiesFor(
    ["a team bought", "a team bought by an existing customer"],
    [
      {
        name: "a padded team name",
        enters: ["a team bought"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          call: { kind: "team checkout", name: "  Acme  ", period: "year" },
        }),
      },
      {
        name: "a person on Pro buys a team",
        enters: ["a team bought", "a team bought by an existing customer"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "personal",
          recorded: true,
          customer: "pro",
          call: { kind: "team checkout", name: "Acme", period: "month" },
        }),
      },
      {
        name: "a person whose trial ended buys a team",
        enters: ["a team bought", "a team bought by an existing customer"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "personal",
          customer: "without a subscription",
          call: { kind: "team checkout", name: "Acme", period: "month" },
        }),
      },
    ],
  ),
  model,
  reached: (checkoutHistory) => reachedStates(checkoutHistory),
  driver,
  check: (checkoutHistory, observations, expected) => {
    if (checkoutHistory.call.kind !== "team checkout" || !expected.outcomes.includes("succeeded")) {
      return pass;
    }
    return compareAnswer(
      "team checkout",
      observations,
      expected,
      (actual) => ({ answer: actual.answer, polarCalls: actual.polarCalls }),
      () => ({
        answer: { outcome: "succeeded", url: expected.url },
        polarCalls: expected.polarCalls,
      }),
    );
  },
  calibrations: [
    {
      name: "the name kept padded",
      law: "team checkout",
      history: { constructed: "a padded team name" },
      corrupt: (trace) =>
        corruptView(trace, (checkoutView) => ({
          ...checkoutView,
          polarCalls: checkoutView.polarCalls.map((call) => call.replace('"Acme"', '"  Acme  "')),
        })),
    },
  ],
});

oracleProperty({
  id: "billing-checkout/refusals",
  owns: OWNS,
  law: {
    statement:
      "For every checkout refused because the organization pays already (AlreadySubscribed), the plan is the other kind's (PlanNotForOrganization) or the plan isn't on sale for that period (BillingUnavailable), every seat change refused (SeatsNotChangeable) and every portal for a customer Polar doesn't know (NoBillingAccount), the caller gets one of the refusals that apply and Polar is asked for nothing.",
    authority:
      "Billing.ts: startCheckout 'refused: AlreadySubscribed'; PLAN_FOR_OTHER_KIND; checkoutFor 'isn't on sale'; openPortal 'The organization has never paid, so it has no billing account yet'. docs/design.md, Billing: 'POST /api/billing/checkout ── Billing.startCheckout (refused: AlreadySubscribed)'; 'Pro is bought only for a personal organization and Team only for a team (PlanNotForOrganization)'; 'Billing.openPortal (refused: NoBillingAccount)'.",
    limits: "When several refusals apply, which one comes back is not a promise.",
  },
  histories: historiesFor(
    [
      "refused: AlreadySubscribed",
      "refused: PlanNotForOrganization",
      "refused: BillingUnavailable",
      "refused: NoBillingAccount",
      "several refusals",
    ],
    [
      {
        name: "a subscribed person checks out again",
        enters: ["refused: AlreadySubscribed"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "personal",
          recorded: true,
          call: { kind: "checkout", plan: "pro", period: "month" },
        }),
      },
      {
        name: "a person picks Team",
        enters: ["refused: PlanNotForOrganization"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "personal",
          call: { kind: "checkout", plan: "team", period: "month" },
        }),
      },
      {
        name: "yearly Team off sale",
        enters: ["refused: BillingUnavailable"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          organization: "team",
          offSale: ["product-team-year"],
          call: { kind: "checkout", plan: "team", period: "year" },
        }),
      },
      {
        name: "a team bought while Team is off sale",
        enters: ["refused: BillingUnavailable"],
        build: (checkoutHistory) => ({
          ...free(checkoutHistory),
          offSale: ["product-team-month"],
          call: { kind: "team checkout", name: "Acme", period: "month" },
        }),
      },
      {
        name: "the portal before paying",
        enters: ["refused: NoBillingAccount"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          customer: "none",
          call: { kind: "portal" },
        }),
      },
      {
        name: "subscribed, the other kind, and off sale",
        enters: ["several refusals"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "team",
          recorded: true,
          offSale: ["product-pro-month"],
          call: { kind: "checkout", plan: "pro", period: "month" },
        }),
      },
    ],
  ),
  model,
  reached: (checkoutHistory) => reachedStates(checkoutHistory),
  driver,
  check: (_checkoutHistory, observations, expected) => {
    if (expected.outcomes.includes("succeeded")) return pass;
    return compareAnswer(
      "refusals",
      observations,
      expected,
      (actual) => ({
        outcome: actual.answer.outcome,
        polarCalls: actual.polarCalls,
        customersCreated: actual.customersCreated,
      }),
      (actual) => ({
        outcome: allowedOutcome(actual, expected),
        polarCalls: [],
        customersCreated: 0,
      }),
    );
  },
  calibrations: [
    {
      name: "a second checkout let through",
      law: "refusals",
      history: { constructed: "a subscribed person checks out again" },
      corrupt: (trace) =>
        corruptView(trace, (checkoutView) => ({
          ...checkoutView,
          answer: { outcome: "succeeded", url: CHECKOUT_URL },
        })),
    },
  ],
});

oracleProperty({
  id: "billing-checkout/seats",
  owns: OWNS,
  law: {
    statement:
      "For every seat change of a subscription Polar lists with seats, a count below the members is refused (SeatsNotChangeable), the count it has asks Polar for nothing, and any other asks Polar to change that subscription to that many seats, charged or credited now; an organization whose subscription has no seats is refused.",
    authority:
      "Billing.ts, changeSeats: 'Never below its members, each one seat; Polar's event records the new count'; 'Only a team on the Team plan pays per seat'. Polar.ts, changeSeats: 'Charged or credited now, prorated'. docs/design.md, Seats: 'POST /api/billing/seats changes the count at Polar, charged now and prorated, never below the members (SeatsNotChangeable)'.",
    limits: "The new count reaches the row only through the next sync, which the plan law holds.",
  },
  histories: historiesFor(
    ["seats unchanged", "seats changed", "seats below the members", "refused: SeatsNotChangeable"],
    [
      {
        name: "the count it has",
        enters: ["seats unchanged"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "team",
          customer: "team",
          customerSeats: 6,
          members: 4,
          call: { kind: "seats", seats: 6 },
        }),
      },
      {
        name: "exactly the members",
        enters: ["seats changed"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "team",
          customer: "team",
          customerSeats: 8,
          members: 5,
          call: { kind: "seats", seats: 5 },
        }),
      },
      {
        name: "one below the members",
        enters: ["seats below the members", "refused: SeatsNotChangeable"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "team",
          customer: "team",
          customerSeats: 8,
          members: 5,
          call: { kind: "seats", seats: 4 },
        }),
      },
      {
        name: "seats for Pro",
        enters: ["refused: SeatsNotChangeable"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          customer: "pro",
          members: 0,
          call: { kind: "seats", seats: 4 },
        }),
      },
    ],
  ),
  model,
  reached: (checkoutHistory) => reachedStates(checkoutHistory),
  driver,
  check: (checkoutHistory, observations, expected) => {
    if (checkoutHistory.call.kind !== "seats") return pass;
    return compareAnswer(
      "seats",
      observations,
      expected,
      (actual) => ({ outcome: actual.answer.outcome, polarCalls: actual.polarCalls }),
      (actual) => ({ outcome: allowedOutcome(actual, expected), polarCalls: expected.polarCalls }),
    );
  },
  calibrations: [
    {
      name: "one below the members let through",
      law: "seats",
      history: { constructed: "one below the members" },
      corrupt: (trace) =>
        corruptView(trace, (checkoutView) => ({
          ...checkoutView,
          answer: { outcome: "succeeded", url: null },
          polarCalls: ["change subscription-0 to 4 seats, invoice"],
        })),
    },
  ],
});

oracleProperty({
  id: "billing-checkout/row-untouched",
  owns: OWNS,
  law: {
    statement:
      "For every checkout, team checkout, seat change, portal and overview, the subscriptions row is the same afterwards as before: only a sync of Polar's state writes it.",
    authority:
      "schema.ts, subscriptions: 'Written only from the provider's state (BillingPlan.syncSubscription), never from a checkout's redirect'. Billing.ts, startCheckout: 'The subscription is recorded from Polar's event, never here'. AGENTS.md, Billing: 'its subscriptions row is written only from Polar's customer state … never from a checkout's redirect'.",
    limits: "The redirect itself is the web app's; this holds the API's calls.",
  },
  histories: historiesFor(
    ["a recorded subscription", "seats changed"],
    [
      {
        name: "seats changed under a recorded row",
        enters: ["a recorded subscription", "seats changed"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "team",
          recorded: true,
          customer: "team",
          customerSeats: 3,
          members: 2,
          call: { kind: "seats", seats: 9 },
        }),
      },
    ],
  ),
  model,
  reached: (checkoutHistory) => reachedStates(checkoutHistory),
  driver,
  check: (_checkoutHistory, observations, expected) =>
    compareAnswer(
      "row untouched",
      observations,
      expected,
      (actual) => ({ rowUnchanged: actual.rowUnchanged }),
      () => ({ rowUnchanged: true }),
    ),
  calibrations: [
    {
      name: "a seat change written to the row",
      law: "row untouched",
      history: { constructed: "seats changed under a recorded row" },
      corrupt: (trace) =>
        corruptView(trace, (checkoutView) => ({ ...checkoutView, rowUnchanged: false })),
    },
  ],
});

oracleProperty({
  id: "billing-checkout/overview",
  owns: OWNS,
  law: {
    statement:
      "For every organization, the overview shows the recorded plan (Free without one), whether its trial is starting, its running sandboxes, repositories and members, and as offers the products on sale for its kind (Pro for a personal organization, Team for a team), Pro before Team and monthly before yearly, each with its price and, on a plan that pays per seat, the seats the price includes and each one more's price; the portal, when Polar knows the customer, opens at Polar's URL.",
    authority:
      "Billing.ts: offerRank 'Pro before Team, monthly before yearly'; overview 'plan, limits: the subscriptions row, else Free'. docs/design.md, Billing: 'usage: SandboxStore.countRunning, Repository.countRepositories; offers: Polar's products'; Seats: 'seats 1 to 3 at no charge, then $5 each (PlanOffer.seats: included, amount)'. Polar.ts, catalogProductOf: 'None for an archived product'; seatsOf.",
    limits: "The offers' order between equal ranks doesn't occur: one product per plan and period.",
  },
  histories: historiesFor(
    ["a team's offers", "a person's offers", "the portal opened"],
    [
      {
        name: "a team's offers, by volume",
        enters: ["a team's offers"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "team",
          seatPricing: "volume",
          offSale: [],
          call: { kind: "overview" },
        }),
      },
      {
        name: "a person's offers, yearly off sale",
        enters: ["a person's offers"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          organization: "personal",
          recorded: false,
          trialJobUnfinished: true,
          offSale: ["product-pro-year"],
          call: { kind: "overview" },
        }),
      },
      {
        name: "the portal of a paying team",
        enters: ["the portal opened"],
        build: (checkoutHistory) => ({
          ...checkoutHistory,
          customer: "team",
          call: { kind: "portal" },
        }),
      },
    ],
  ),
  model,
  reached: (checkoutHistory) => reachedStates(checkoutHistory),
  driver,
  check: (checkoutHistory, observations, expected) => {
    const { kind } = checkoutHistory.call;
    if ((kind !== "overview" && kind !== "portal") || !expected.outcomes.includes("succeeded")) {
      return pass;
    }
    return compareAnswer(
      "overview",
      observations,
      expected,
      (actual) => ({
        answer: actual.answer,
        overview: actual.overview,
        polarCalls: actual.polarCalls,
      }),
      () => ({
        answer: { outcome: "succeeded", url: expected.url },
        overview: expected.overview,
        polarCalls: expected.polarCalls,
      }),
    );
  },
  calibrations: [
    {
      name: "yearly before monthly",
      law: "overview",
      history: { constructed: "a team's offers, by volume" },
      corrupt: (trace) =>
        corruptView(trace, (checkoutView) => {
          if (checkoutView.overview === null) return checkoutView;
          return {
            ...checkoutView,
            overview: {
              ...checkoutView.overview,
              offers: checkoutView.overview.offers.toReversed(),
            },
          };
        }),
    },
  ],
});
