/**
 * This oracle owns how an organization's plan follows what it pays Polar for: the `subscriptions`
 * row and the plan that `BillingPlan.syncSubscription` leaves, read back through `currentSubscription`
 * and `planOf` after every sync, and the team a paid Team checkout creates. It owns
 * `apps/server/src/billing/BillingPlan.ts` and `apps/server/src/billing/Polar.ts`.
 *
 * ```ts
 * syncSubscription(organization) // → no customer, or no active subscription: no row, plan Free
 * syncSubscription(organization) // → one active or trialing subscription: its product's plan and period, status, seats, period end, cancel at period end
 * syncSubscription(organization) // → a product without sbx's plan: a defect, the row as it was
 * syncSubscription(personal)     // → Free or Pro, whatever product Polar's portal moved it to
 * syncSubscription(teamToBe)     // → the team created once, when its paid subscription names it
 * ```
 *
 * Events arrive twice, late and out of order, and the hourly reconcile syncs again: does the row
 * depend on which delivery came last, or only on what Polar says now? And what does a personal
 * organization get when its owner switches the Pro subscription to Team in Polar's customer portal,
 * which lets a customer move to any public product?
 *
 * Three parts decide it. Polar's customer state is the only source: its `active_subscriptions` lists
 * what the customer pays for now (`active` or `trialing`; one cancelled at period end stays active
 * until then). The catalog maps a product to its plan by `metadata.sbx_plan`, archived products
 * included. The organization's kind limits the plans it can be on: Free or Pro for a personal one,
 * Free or Team for a team.
 *
 * For every history of customer states with each organization's own kind of product, delivered any
 * number of times and in any order, after each sync the row and the plan are what Polar's current
 * state says: no row and Free without an active subscription, else the subscription's plan, period,
 * status, seats, period end and cancellation (BillingPlan.ts: "one active or trialing subscription is
 * its plan, none is Free"; design.md, Billing: "whatever event arrives, the job reads the customer's
 * state anew, so events that arrive out of order or twice record the same thing"). A product without
 * a plan is a defect that keeps the row ("a product is missing its plan, not a payment"), and a
 * customer whose organization doesn't exist and names no team records nothing. For every customer
 * state, including a product of the other kind, a personal organization's plan is Free or Pro and a
 * team's is Free or Team (AGENTS.md and design.md, Billing). For every customer state of an
 * organization that doesn't exist yet, a team is created exactly when an active or trialing
 * subscription names it and its owner still has an account, once, with its secret folder (design.md,
 * "Teams are bought, not created").
 *
 * The model walks the history with the row and the organization it predicts, from the plan alone.
 * The driver runs the real `BillingPlan` and `Polar` services: Polar answers at its HTTP API with
 * bodies typed by distilled's SDK, the `subscriptions` table answers Drizzle's own SQL, and the
 * organization and secret store are in memory. It records each sync's outcome, the row, the plan,
 * the organization's kind and the teams and folders created. Histories vary the organization, the
 * products (sbx's by month and year, an archived one, someone else's), status, seats, period end,
 * cancellation, team metadata, repeats and revisits; constructed histories pin each edge.
 *
 * Limits: a customer has at most one active subscription, Polar's default; with several, which one
 * is the plan is undecided. Team metadata appears only on Team products, since only Team's checkout
 * sets it. Polar's state is read as it is: `past_due` and `trial_ended` subscriptions are not in it.
 */
import { BillingPlan } from "@sbx/server/billing/BillingPlan";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as fc from "fast-check";

import {
  type CustomerSpec,
  daysFromNow,
  isCrash,
  makeWorld,
  ORGANIZATION_ID,
  type OrganizationKind,
  POLAR_HOSTS,
  PRODUCTS,
  type ProductId,
  type ProductSpec,
  runBilling,
  type SubscriptionSpec,
} from "./billing-harness.ts";

const subscriptionArbitrary = fc.record({
  productId: fc.constantFrom(...PRODUCTS.map((productSpec) => productSpec.id)),
  status: fc.constantFrom("active", "trialing"),
  seats: fc.option(fc.integer({ min: 1, max: 12 }), { nil: null }),
  periodEndDays: fc.integer({ min: -3, max: 400 }),
  cancelAtPeriodEnd: fc.boolean(),
  namesTeam: fc.boolean(),
});

const customerArbitrary: fc.Arbitrary<CustomerSpec> = fc.oneof(
  { arbitrary: fc.constant(null), weight: 1 },
  {
    arbitrary: fc.record({ subscriptions: fc.array(subscriptionArbitrary, { maxLength: 1 }) }),
    weight: 5,
  },
);

const historyArbitrary = fc.record({
  organization: fc.record({
    kind: fc.constantFrom("personal", "team", "absent"),
    ownerExists: fc.boolean(),
    createdDaysAgo: fc.integer({ min: 0, max: 60 }),
    members: fc.integer({ min: 1, max: 5 }),
  }),
  /** A sync that stopped after the folder but before the team. */
  folderExists: fc.boolean(),
  polarEnvironment: fc.constantFrom("production", "sandbox"),
  states: fc.array(
    fc.record({ customer: customerArbitrary, deliveries: fc.integer({ min: 1, max: 2 }) }),
    { minLength: 1, maxLength: 5 },
  ),
});
type SyncHistory = typeof historyArbitrary extends fc.Arbitrary<infer History> ? History : never;
type Delivery = SyncHistory["states"][number];

const productSpecOf = (productId: ProductId): ProductSpec => {
  const productSpec = PRODUCTS.find((each) => each.id === productId);
  if (productSpec === undefined) throw new Error(`No product ${productId}`);
  return productSpec;
};

/**
 * Polar's own rules for a subscription: seats exactly on a seat-based product, and the team's
 * metadata only on Team, the one checkout that sets it.
 */
const asPolarHasIt = (subscriptionSpec: SubscriptionSpec): SubscriptionSpec => {
  const productSpec = productSpecOf(subscriptionSpec.productId);
  let seats: number | null = null;
  if (productSpec.seatBased) seats = subscriptionSpec.seats ?? 3;
  return {
    ...subscriptionSpec,
    seats,
    namesTeam: subscriptionSpec.namesTeam && productSpec.plan === "team",
  };
};

const mapSubscriptions = (
  syncHistory: SyncHistory,
  rewriteSubscription: (subscriptionSpec: SubscriptionSpec) => SubscriptionSpec,
): SyncHistory => ({
  ...syncHistory,
  states: syncHistory.states.map((delivery): Delivery => {
    if (delivery.customer === null) return delivery;
    return {
      ...delivery,
      customer: { subscriptions: delivery.customer.subscriptions.map(rewriteSubscription) },
    };
  }),
});

const resolveAsPolar = (syncHistory: SyncHistory) => mapSubscriptions(syncHistory, asPolarHasIt);

/** The product of the organization's own kind with the same period. */
const ownKindProduct = (productId: ProductId, organizationKind: OrganizationKind): ProductId => {
  const productSpec = productSpecOf(productId);
  if (productSpec.plan === null) return productId;
  let ownPlan = "team";
  if (organizationKind === "personal") ownPlan = "pro";
  if (productSpec.plan === ownPlan) return productId;
  const ownProduct = PRODUCTS.find(
    (each) => each.plan === ownPlan && each.period === productSpec.period && !each.archived,
  );
  return ownProduct?.id ?? productId;
};

/** For the plan law: each organization's own kind of product (an absent one becomes a team). */
const resolveOwnKind = (syncHistory: SyncHistory) =>
  mapSubscriptions(syncHistory, (subscriptionSpec) =>
    asPolarHasIt({
      ...subscriptionSpec,
      productId: ownKindProduct(subscriptionSpec.productId, syncHistory.organization.kind),
    }),
  );

type SubscriptionView = {
  readonly plan: string;
  readonly period: string;
  readonly status: string;
  readonly seats: number | null;
  readonly currentPeriodEnd: string;
  readonly cancelAtPeriodEnd: boolean;
};

type SyncView = {
  readonly outcome: "recorded" | "defect" | "failed";
  readonly subscription: SubscriptionView | null;
  readonly plan: string;
  readonly organization: "personal" | "team" | null;
  readonly teamsCreated: number;
  readonly folders: number;
};

/**
 * The model's step: what Polar's state now says, the row only where the state can't be read (a
 * product without a plan, or a customer with nothing to record on).
 */
const modelSyncs = (syncHistory: SyncHistory): ReadonlyArray<SyncView> => {
  let recordedSubscription: SubscriptionView | null = null;
  let organization: SyncView["organization"] = null;
  if (syncHistory.organization.kind !== "absent") organization = syncHistory.organization.kind;
  let teamsCreated = 0;
  let folders = Number(syncHistory.folderExists);
  const views: Array<SyncView> = [];
  for (const delivery of syncHistory.states) {
    for (let each = 0; each < delivery.deliveries; each += 1) {
      const [subscription] = delivery.customer?.subscriptions ?? [];
      let syncOutcome: SyncView["outcome"] = "recorded";
      if (subscription === undefined) {
        recordedSubscription = null;
      } else {
        const paidTeam = subscription.namesTeam && syncHistory.organization.ownerExists;
        if (organization === null && paidTeam) {
          organization = "team";
          teamsCreated += 1;
          folders = 1;
        }
        const productSpec = productSpecOf(subscription.productId);
        if (organization !== null && productSpec.plan === null) syncOutcome = "defect";
        if (organization !== null && productSpec.plan !== null) {
          recordedSubscription = {
            plan: productSpec.plan,
            period: productSpec.period,
            status: subscription.status,
            seats: subscription.seats,
            currentPeriodEnd: daysFromNow(subscription.periodEndDays).toISOString(),
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          };
        }
      }
      views.push({
        outcome: syncOutcome,
        subscription: recordedSubscription,
        plan: recordedSubscription?.plan ?? "free",
        organization,
        teamsCreated,
        folders,
      });
    }
  }
  return views;
};

const outcomeOf = (exit: Exit.Exit<void, object>): SyncView["outcome"] => {
  if (Exit.isSuccess(exit)) return "recorded";
  if (Cause.hasFails(exit.cause)) return "failed";
  return "defect";
};

const driver = async (
  syncHistory: SyncHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const billingWorld = makeWorld(syncHistory.organization, null);
  billingWorld.polarEnvironment = syncHistory.polarEnvironment;
  if (syncHistory.folderExists) billingWorld.folders.push(`/${ORGANIZATION_ID}`);
  const views = await runBilling(
    billingWorld,
    Effect.gen(function* () {
      const billingPlan = yield* BillingPlan;
      const recorded: Array<SyncView> = [];
      for (const delivery of syncHistory.states) {
        billingWorld.customer = delivery.customer;
        for (let each = 0; each < delivery.deliveries; each += 1) {
          const exit = yield* Effect.exit(billingPlan.syncSubscription(ORGANIZATION_ID));
          const storedSubscription = yield* billingPlan.currentSubscription(ORGANIZATION_ID);
          let recordedSubscription: SubscriptionView | null = null;
          if (storedSubscription !== null) {
            recordedSubscription = {
              ...storedSubscription,
              currentPeriodEnd: storedSubscription.currentPeriodEnd.toISOString(),
            };
          }
          const { organization } = billingWorld;
          let kind: SyncView["organization"] = null;
          if (organization !== null) kind = "team";
          if (organization?.personal === true) kind = "personal";
          recorded.push({
            outcome: outcomeOf(exit),
            subscription: recordedSubscription,
            plan: (yield* billingPlan.planOf(ORGANIZATION_ID)).plan,
            organization: kind,
            teamsCreated: billingWorld.events.filter((event) => event.startsWith("create team"))
              .length,
            folders: billingWorld.folders.length,
          });
        }
      }
      return recorded;
    }),
  );
  const endpoints = new Set(
    billingWorld.polarRequests.map(
      (polarRequest) => `${polarRequest.host} ${polarRequest.version}`,
    ),
  );
  observe("polar endpoints", [...endpoints].toSorted());
  if (isCrash(views)) {
    observe("crash", views.crashed);
    return;
  }
  views.forEach((view, index) => observe(`sync ${index + 1}`, view));
};

const syncViews = (observations: ReadonlyArray<Observation>) =>
  observations.filter((observation) => observation.checkpoint.startsWith("sync "));

/** Compares each sync's view, picked by `fields`, in order; a missing sync is a difference too. */
const compareSyncs = (
  law: string,
  observations: ReadonlyArray<Observation>,
  expected: ReadonlyArray<SyncView>,
  fields: (view: SyncView) => object,
) => {
  const observed = syncViews(observations);
  for (const [index, owed] of expected.entries()) {
    const checkpoint = `sync ${index + 1}`;
    const actual = observed[index]?.value;
    if (!isSyncView(actual)) {
      return differs(checkpoint, law, actual, fields(owed), "no sync view") ?? pass;
    }
    const difference = differs(checkpoint, law, fields(actual), fields(owed));
    if (difference !== undefined) return difference;
  }
  return pass;
};

const isSyncView = (value: unknown): value is SyncView =>
  typeof value === "object" && value !== null && "outcome" in value && "subscription" in value;

const subscription = (
  productId: ProductId,
  overrides: Partial<SubscriptionSpec> = {},
): SubscriptionSpec => ({
  productId,
  status: "active",
  seats: 3,
  periodEndDays: 30,
  cancelAtPeriodEnd: false,
  namesTeam: false,
  ...overrides,
});

const paying = (...subscriptions: Array<SubscriptionSpec>): CustomerSpec => ({ subscriptions });

const withOrganization = (
  syncHistory: SyncHistory,
  organizationKind: OrganizationKind,
  states: SyncHistory["states"],
  ownerExists = true,
): SyncHistory => ({
  ...syncHistory,
  organization: { ...syncHistory.organization, kind: organizationKind, ownerExists },
  states,
});

const once = (customerSpec: CustomerSpec): Delivery => ({ customer: customerSpec, deliveries: 1 });
const twice = (customerSpec: CustomerSpec): Delivery => ({
  customer: customerSpec,
  deliveries: 2,
});

/** The states each law needs, named from the plan and the model's views. */
const reachedStates = (syncHistory: SyncHistory) => {
  const states = new Set<string>();
  const views = modelSyncs(syncHistory);
  const customers = syncHistory.states.flatMap((delivery) =>
    Array.from({ length: delivery.deliveries }, () => delivery.customer),
  );
  customers.forEach((customer, index) => {
    const view = views[index];
    const [paid] = customer?.subscriptions ?? [];
    if (customer === null) states.add("no customer");
    if (customer !== null && paid === undefined) states.add("a customer without a subscription");
    if (paid === undefined || view === undefined) return;
    const productSpec = productSpecOf(paid.productId);
    if (paid.status === "trialing" && view.subscription !== null) states.add("a trial");
    if (paid.cancelAtPeriodEnd && view.subscription !== null) states.add("cancelled at period end");
    if (productSpec.archived && view.subscription !== null) states.add("an archived product");
    if (productSpec.plan === null && view.outcome === "defect" && index > 0) {
      const before = views[index - 1];
      if (before?.subscription !== null) states.add("a product without a plan keeps the row");
    }
    if (view.organization === null) states.add("nothing to record on");
    if (view.organization === "personal" && productSpec.plan === "team") {
      states.add("a personal organization on Team");
    }
    if (view.teamsCreated > (views[index - 1]?.teamsCreated ?? 0)) states.add("a team created");
  });
  const repeated = syncHistory.states.some(
    (delivery) => delivery.deliveries > 1 && delivery.customer?.subscriptions.length === 1,
  );
  if (repeated) states.add("a delivery repeated");
  const keys = syncHistory.states.map((delivery) => JSON.stringify(delivery.customer));
  if (keys.some((key, index) => keys.indexOf(key) < index - 1 && keys[index - 1] !== key)) {
    states.add("a state revisited after another");
  }
  if (
    syncHistory.organization.kind === "absent" &&
    !syncHistory.organization.ownerExists &&
    customers.some((customer) => customer?.subscriptions.some((each) => each.namesTeam))
  ) {
    states.add("a team whose owner is gone");
  }
  if (syncHistory.folderExists && views.some((view) => view.teamsCreated > 0)) {
    states.add("a team whose folder exists");
  }
  return states;
};

const ALL_STATES = [
  "no customer",
  "a customer without a subscription",
  "a trial",
  "cancelled at period end",
  "an archived product",
  "a product without a plan keeps the row",
  "nothing to record on",
  "a delivery repeated",
  "a state revisited after another",
  "a personal organization on Team",
  "a team created",
  "a team whose owner is gone",
  "a team whose folder exists",
];

/** Each law requires the states its constructed histories enter and counts the rest. */
const measuredBesides = (required: ReadonlyArray<string>) =>
  ALL_STATES.filter((state) => !required.includes(state));

const PLAN_STATES = [
  "no customer",
  "a customer without a subscription",
  "a trial",
  "cancelled at period end",
  "an archived product",
  "a product without a plan keeps the row",
  "nothing to record on",
  "a delivery repeated",
  "a state revisited after another",
];

const planConstructed = [
  {
    name: "Pro, then no customer",
    enters: ["no customer"],
    build: (syncHistory: SyncHistory): SyncHistory =>
      withOrganization(syncHistory, "personal", [
        once(paying(subscription("product-pro-month", { seats: null }))),
        once(null),
      ]),
  },
  {
    name: "Team, then cancelled for good",
    enters: ["a customer without a subscription", "cancelled at period end"],
    build: (syncHistory: SyncHistory): SyncHistory =>
      withOrganization(syncHistory, "team", [
        once(paying(subscription("product-team-year", { cancelAtPeriodEnd: true }))),
        once(paying()),
      ]),
  },
  {
    name: "a trial delivered twice",
    enters: ["a trial", "a delivery repeated"],
    build: (syncHistory: SyncHistory): SyncHistory =>
      withOrganization(syncHistory, "personal", [
        twice(paying(subscription("product-pro-month", { status: "trialing", seats: null }))),
      ]),
  },
  {
    name: "an archived product, then someone else's",
    enters: ["an archived product", "a product without a plan keeps the row"],
    build: (syncHistory: SyncHistory): SyncHistory =>
      withOrganization(syncHistory, "personal", [
        once(paying(subscription("product-pro-month-old", { seats: null }))),
        once(paying(subscription("product-foreign", { seats: null }))),
      ]),
  },
  {
    name: "a customer with no organization",
    enters: ["nothing to record on"],
    build: (syncHistory: SyncHistory): SyncHistory =>
      withOrganization(syncHistory, "absent", [
        once(paying(subscription("product-team-month", { namesTeam: false }))),
      ]),
  },
  {
    name: "a late event after a newer one",
    enters: ["a state revisited after another"],
    build: (syncHistory: SyncHistory): SyncHistory =>
      withOrganization(syncHistory, "team", [
        once(paying(subscription("product-team-month", { seats: 4 }))),
        once(paying(subscription("product-team-month", { seats: 7 }))),
        once(paying(subscription("product-team-month", { seats: 4 }))),
      ]),
  },
];

const planHistories = {
  arbitrary: historyArbitrary,
  states: PLAN_STATES,
  measured: measuredBesides(PLAN_STATES),
  runs: 20,
  bases: 2,
  fixedSeeds: [1],
  constructed: planConstructed,
};

const corruptSync = (
  trace: ReadonlyArray<Observation>,
  corrupt: (view: SyncView) => SyncView,
): ReadonlyArray<Observation> =>
  trace.map((observation) => {
    if (!observation.checkpoint.startsWith("sync ") || !isSyncView(observation.value))
      return observation;
    return { ...observation, value: corrupt(observation.value) };
  });

const OWNS = ["apps/server/src/billing/BillingPlan.ts", "apps/server/src/billing/Polar.ts"];

oracleProperty({
  id: "billing-sync/plan",
  owns: OWNS,
  law: {
    statement:
      "For every history of Polar customer states with each organization's own kind of product, delivered any number of times and in any order, after each sync the subscriptions row and the plan are what Polar's current state says: no row and Free without an active or trialing subscription, else its product's plan and period, its status, seats, period end and cancellation at period end; a product without sbx's plan is a defect that keeps the row as it was, and a customer whose organization doesn't exist and names no team records nothing.",
    authority:
      "BillingPlan.ts, syncSubscription: 'one active or trialing subscription is its plan, none is Free'; 'a product is missing its plan, not a payment'; 'A customer whose organization isn't there and named no team: nothing to record it on'. schema.ts: 'Written only from the provider's state'. docs/design.md, Billing: 'whatever event arrives, the job reads the customer's state anew, so events that arrive out of order or twice record the same thing'. Polar's subscription docs: a subscription cancelled at period end stays active until current_period_end.",
    limits:
      "At most one active subscription per customer (Polar's default). A product of the other kind's plan is the organization-kind law's.",
  },
  histories: planHistories,
  resolve: resolveOwnKind,
  model: (syncHistory) => modelSyncs(syncHistory),
  reached: (syncHistory) => reachedStates(syncHistory),
  driver,
  check: (_syncHistory, observations, expected) =>
    compareSyncs("plan", observations, expected, (view) => ({
      outcome: view.outcome,
      subscription: view.subscription,
      plan: view.plan,
    })),
  calibrations: [
    {
      name: "a late event wins",
      law: "plan",
      history: { constructed: "a late event after a newer one" },
      corrupt: (trace) =>
        corruptSync(trace, (view) => {
          if (view.subscription === null) return view;
          return { ...view, subscription: { ...view.subscription, seats: 7 } };
        }),
    },
    {
      name: "a product without a plan drops to Free",
      law: "plan",
      history: { constructed: "an archived product, then someone else's" },
      corrupt: (trace) =>
        corruptSync(trace, (view) => {
          if (view.outcome !== "defect") return view;
          return { ...view, outcome: "recorded", subscription: null, plan: "free" };
        }),
    },
  ],
});

/** The plans each kind of organization can be on; one that doesn't exist is on none but Free. */
const PLANS_OF_KIND = {
  personal: ["free", "pro"],
  team: ["free", "team"],
  absent: ["free"],
} as const;

oracleProperty({
  id: "billing-sync/organization-kind",
  owns: OWNS,
  law: {
    statement:
      "For every history of Polar customer states, including a subscription moved in Polar's customer portal to a product of the other kind's plan, after each sync a personal organization's plan is Free or Pro and a team's is Free or Team.",
    authority:
      "AGENTS.md, Billing: 'A personal organization is on Free or Pro, a team on Free or Team'. docs/design.md, Billing: 'A personal organization is one person, on Free or Pro; a team organization is on Free or Team'; 'Pro is bought only for a personal organization and Team only for a team'. Polar's subscription docs: the customer portal's 'Change plan' moves a subscription to any public product, on by default, and a non-seat subscription may move to a seat-based product.",
    limits:
      "Which of its own plans a mismatched organization is left on (Free, or the row it had) is not decided here; either satisfies the law.",
  },
  histories: {
    arbitrary: historyArbitrary,
    states: ["a personal organization on Team"],
    measured: measuredBesides(["a personal organization on Team"]),
    runs: 20,
    bases: 2,
    fixedSeeds: [1],
    constructed: [
      {
        name: "Pro moved to Team in the portal",
        enters: ["a personal organization on Team"],
        build: (syncHistory: SyncHistory): SyncHistory =>
          withOrganization(syncHistory, "personal", [
            once(paying(subscription("product-pro-month", { seats: null }))),
            once(paying(subscription("product-team-month", { seats: 3 }))),
          ]),
      },
    ],
  },
  resolve: resolveAsPolar,
  model: (syncHistory) => modelSyncs(syncHistory),
  reached: (syncHistory) => reachedStates(syncHistory),
  driver,
  check: (_syncHistory, observations, expected) => {
    const observed = syncViews(observations);
    for (const [index, owed] of expected.entries()) {
      const checkpoint = `sync ${index + 1}`;
      const actual = observed[index]?.value;
      if (!isSyncView(actual)) {
        return differs(checkpoint, "organization kind", actual, owed.plan, "no sync view") ?? pass;
      }
      const allowed: ReadonlyArray<string> = PLANS_OF_KIND[owed.organization ?? "absent"];
      if (!allowed.includes(actual.plan)) {
        return (
          differs(
            checkpoint,
            "organization kind",
            { organization: owed.organization, plan: actual.plan },
            { organization: owed.organization, plan: allowed.join(" or ") },
            "the organization is on a plan its kind can't be on",
          ) ?? pass
        );
      }
    }
    return pass;
  },
  calibrations: [
    {
      name: "a personal organization on Team",
      law: "organization kind",
      history: { constructed: "Pro moved to Team in the portal" },
      corrupt: (trace) =>
        corruptSync(trace, (view) => {
          if (view.organization !== "personal") return view;
          return { ...view, plan: "team" };
        }),
    },
  ],
});

const TEAM_STATES = [
  "a team created",
  "a team whose owner is gone",
  "a team whose folder exists",
  "a delivery repeated",
  "nothing to record on",
];

oracleProperty({
  id: "billing-sync/paid-team",
  owns: OWNS,
  law: {
    statement:
      "For every history of Polar customer states for an organization id that has no organization yet, a team (not a personal organization) is created exactly when an active or trialing subscription names it and its owner still has an account, once however often it is synced, with its secret folder; no other state creates an organization.",
    authority:
      "docs/design.md, 'Teams are bought, not created': 'the organization has no row and the subscription names a team ─▶ its secret folder (one that exists already is kept), then the organization and its owner in one transaction (a second delivery changes nothing)'; 'An owner who deleted their account before the team was created leaves a paid subscription and no team'. BillingPlan.ts, createTeamPaidFor: 'Made with its secret folder, as Better Auth's teams are, and only once'.",
    limits: "The team's name and owner are the fake store's; the transaction is AuthStore's.",
  },
  histories: {
    arbitrary: historyArbitrary,
    states: TEAM_STATES,
    measured: measuredBesides(TEAM_STATES),
    runs: 20,
    bases: 2,
    fixedSeeds: [1],
    constructed: [
      {
        name: "a paid Team checkout delivered twice",
        enters: ["a team created", "a delivery repeated"],
        build: (syncHistory: SyncHistory): SyncHistory => ({
          ...withOrganization(syncHistory, "absent", [
            twice(paying(subscription("product-team-month", { namesTeam: true }))),
          ]),
          folderExists: false,
        }),
      },
      {
        name: "the owner deleted their account first",
        enters: ["a team whose owner is gone", "nothing to record on"],
        build: (syncHistory: SyncHistory): SyncHistory =>
          withOrganization(
            syncHistory,
            "absent",
            [once(paying(subscription("product-team-year", { namesTeam: true })))],
            false,
          ),
      },
      {
        name: "a sync that stopped after the folder",
        enters: ["a team whose folder exists", "a team created"],
        build: (syncHistory: SyncHistory): SyncHistory => ({
          ...withOrganization(syncHistory, "absent", [
            once(paying(subscription("product-team-month", { namesTeam: true }))),
          ]),
          folderExists: true,
        }),
      },
    ],
  },
  resolve: resolveAsPolar,
  model: (syncHistory) => modelSyncs(syncHistory),
  reached: (syncHistory) => reachedStates(syncHistory),
  driver,
  check: (_syncHistory, observations, expected) =>
    compareSyncs("paid team", observations, expected, (view) => ({
      organization: view.organization,
      teamsCreated: view.teamsCreated,
      // The folder is made before the team; one left when the owner is gone is not the law's.
      teamHasFolder: view.organization !== "team" || view.teamsCreated === 0 || view.folders > 0,
    })),
  calibrations: [
    {
      name: "a team created twice",
      law: "paid team",
      history: { constructed: "a paid Team checkout delivered twice" },
      corrupt: (trace) =>
        corruptSync(trace, (view) => ({ ...view, teamsCreated: view.teamsCreated * 2 })),
    },
  ],
});

oracleProperty({
  id: "billing-sync/polar-api",
  owns: OWNS,
  law: {
    statement:
      "For every history of syncs, every call sbx makes to Polar goes to the API of the environment it is configured for (production unless SBX_POLAR_ENVIRONMENT is sandbox) and names Polar's API version 2027-01.",
    authority:
      "Polar.ts: 'The version of Polar's API sbx is written against. A request without one gets Polar's newest, which changes under sbx'; POLAR_API_VERSION = '2027-01'; PolarConfig's SBX_POLAR_ENVIRONMENT defaults to production. docs/design.md, Billing: 'Locally, an organization in Polar's sandbox … with SBX_POLAR_ENVIRONMENT=sandbox'; trial: 'from API version 2027-01, the version sbx sends on every call'.",
    limits: "Only the calls a sync makes: the customer's state and the products.",
  },
  histories: {
    arbitrary: historyArbitrary,
    states: ["Polar's sandbox"],
    measured: measuredBesides([]),
    runs: 10,
    bases: 2,
    fixedSeeds: [1],
    constructed: [
      {
        name: "a sync against Polar's sandbox",
        enters: ["Polar's sandbox"],
        build: (syncHistory: SyncHistory): SyncHistory => ({
          ...withOrganization(syncHistory, "personal", [
            once(paying(subscription("product-pro-year", { seats: null }))),
          ]),
          polarEnvironment: "sandbox",
        }),
      },
    ],
  },
  resolve: resolveAsPolar,
  model: (syncHistory) => [`${POLAR_HOSTS[syncHistory.polarEnvironment]} 2027-01`],
  reached: (syncHistory) => {
    const states = reachedStates(syncHistory);
    if (syncHistory.polarEnvironment === "sandbox") states.add("Polar's sandbox");
    return states;
  },
  driver,
  check: (_syncHistory, observations, expected) =>
    differs(
      "polar endpoints",
      "polar api",
      observations.find((observation) => observation.checkpoint === "polar endpoints")?.value,
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: "production's API for the sandbox",
      law: "polar api",
      history: { constructed: "a sync against Polar's sandbox" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "polar endpoints") return observation;
          return { ...observation, value: [`${POLAR_HOSTS.production} 2027-01`] };
        }),
    },
  ],
});
