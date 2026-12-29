/**
 * This oracle owns the card-less Pro trial of a personal organization: whether the trial job asks
 * Polar for one, what it records afterwards, and the job that a new personal organization queues,
 * checked on the calls Polar receives and the row `currentSubscription` reads after
 * `BillingPlan.startTrial` and `queueTrial`, and on what `shownPlanOf` tells the person meanwhile. It
 * owns `apps/server/src/billing/BillingPlan.ts`.
 *
 * ```ts
 * startTrial(personal, made 3 days ago, no subscription) // → Polar asked for Pro by the month; the row Pro, trialing
 * startTrial(personal, made 7 days ago)                // → nothing asked: the trial window has passed
 * startTrial(team)                                      // → nothing asked: a team is bought, never trialed
 * startTrial(personal) while Polar lists it 2 s later   // → the row Pro, trialing, without a retry
 * startTrial(personal) while Polar lists it 6 s later   // → fails, and its retry records the trial
 * queueTrial(personal)                                   // → one BillingTrial job in billing:<id>, keyed by the organization
 * shownPlanOf(personal) while that job runs              // → Free, trialStarting: true; then Pro, false
 * ```
 *
 * A personal organization made 6 days and 23 hours ago still gets its trial; one made exactly 7
 * days ago doesn't. When Polar has made the trial but its customer state doesn't list it yet, does
 * the job record Free and stop, wait, or fail so that it runs again? And when the job ends between
 * two reads of a page's plan, may the page say Free with no trial on its way?
 *
 * Three parts decide it. The window is the 7 days after the personal organization was made. The
 * offer is Pro by the month while Polar sells it (an archived product is no offer). Polar's answer
 * is the trial it made, a refusal because the customer had one or has a subscription, or a trial
 * its customer state lists only later.
 *
 * For every organization, moment and Polar answer, the job asks Polar for a Pro subscription by the
 * month exactly when the organization is personal, younger than 7 days, has no recorded
 * subscription and Pro by the month is on sale, and makes the Polar customer first exactly when
 * Polar has none (design.md, Billing: "the hourly reconcile queues one for every personal
 * organization younger than 7 days without a subscription … The job makes the Polar customer and
 * calls Create Subscription on Pro"). For every such job, afterwards the row is what Polar's state
 * then says; a trial Polar lists within 5 seconds of making it is recorded by that same job in the
 * second it is listed, a job with no new trial ends at once, and one Polar lists later fails the job, whose retry, which Polar refuses, records the trial (BillingPlan.ts, startTrial: "Polar refuses a customer who had a trial,
 * so sending it again starts nothing and only records it"). For every personal organization,
 * queueing its trial stores one BillingTrial job in its billing queue, keyed by the organization
 * (design.md: "Creating the personal organization queues a BillingTrial job"). For every read of the
 * plan, the organization's trial is starting exactly while that job is unfinished and no subscription
 * is recorded, and a job that records the trial and ends during the read never shows as Free with no
 * trial starting (design.md: "until it is recorded, the plan says that the trial is starting").
 *
 * The model reads the plan alone. The driver runs the real `BillingPlan` and `Polar` on a test clock
 * at the history's moment, with Polar faked at its HTTP API: it records each call, answers as the
 * history says, refuses a trial to a customer with a subscription, and lists a made trial 0 to 8
 * seconds later. Histories vary the kind, the age in hours (concentrated at 7 days), a recorded
 * subscription, the Polar customer, whether Pro by the month is on sale, Polar's answer, and whether
 * the job is unfinished, finished, or ends during the read of the plan.
 *
 * Limits: which organizations the reconcile sends the job for is `AuthStore`'s query and
 * `BillingJobs`'; the trial's own length is the product's, set in Polar.
 */
import { BillingPlan } from "@sbx/server/billing/BillingPlan";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as fc from "fast-check";

import {
  type CustomerSpec,
  daysFromNow,
  isCrash,
  makeWorld,
  ORGANIZATION_ID,
  PRODUCTS,
  runBilling,
  type StoredRow,
  TRIAL_SUBSCRIPTION,
  type TrialAnswer,
} from "./billing-harness.ts";

const WINDOW_HOURS = 7 * 24;

/** How long the job itself waits for Polar to list the trial it made. */
const LISTED_WITHIN_SECONDS = 5;
const MAX_LISTED_AFTER_SECONDS = 8;

const historyArbitrary = fc.record({
  kind: fc.constantFrom("personal", "team"),
  createdHoursAgo: fc.oneof(
    fc.integer({ min: WINDOW_HOURS - 2, max: WINDOW_HOURS + 1 }),
    fc.integer({ min: 0, max: 30 * 24 }),
  ),
  /** sbx recorded a subscription already: Polar lists it too. */
  recorded: fc.boolean(),
  /** Polar's customer before the job: none, one without a subscription, or one paying for Pro. */
  customer: fc.constantFrom("none", "without a subscription", "paying"),
  proMonthOnSale: fc.boolean(),
  answer: fc.constantFrom<TrialAnswer>("creates", "refuses"),
  listedAfterSeconds: fc.integer({ min: 0, max: MAX_LISTED_AFTER_SECONDS }),
  /** The organization's trial job while a page reads its plan. */
  job: fc.constantFrom("unfinished", "finished", "ends during the read"),
});
type TrialHistory = typeof historyArbitrary extends fc.Arbitrary<infer History> ? History : never;

const PAID_SUBSCRIPTION = { ...TRIAL_SUBSCRIPTION, status: "active", periodEndDays: 20 } as const;

/** What Polar holds before the job: a recorded subscription is one Polar lists. */
const customerBefore = (trialHistory: TrialHistory): CustomerSpec => {
  if (trialHistory.recorded || trialHistory.customer === "paying") {
    return { subscriptions: [PAID_SUBSCRIPTION] };
  }
  if (trialHistory.customer === "none") return null;
  return { subscriptions: [] };
};

const rowOf = (subscription: typeof TRIAL_SUBSCRIPTION | typeof PAID_SUBSCRIPTION): RowView => ({
  plan: "pro",
  status: subscription.status,
  currentPeriodEnd: daysFromNow(subscription.periodEndDays).toISOString(),
});

type RowView = {
  readonly plan: string;
  readonly status: string;
  readonly currentPeriodEnd: string;
};

type TrialView = {
  readonly polarCalls: ReadonlyArray<string>;
  readonly first: { readonly outcome: string; readonly row: RowView | null };
  /** The job's retry, run only after a failure, once Polar lists what it made. */
  readonly retry: { readonly outcome: string; readonly row: RowView | null } | null;
  /** How long the first attempt ran: it stops as soon as there is nothing left to wait for. */
  readonly seconds: number;
  readonly queued: ReadonlyArray<string>;
  /** What a page reads before the trial job runs here, as the history's own job stands. */
  readonly shown: { readonly plan: string; readonly trialStarting: boolean };
};

const shownOf = (trialHistory: TrialHistory): TrialView["shown"] => {
  if (trialHistory.recorded) return { plan: "pro", trialStarting: false };
  if (trialHistory.job === "ends during the read") return { plan: "pro", trialStarting: false };
  return { plan: "free", trialStarting: trialHistory.job === "unfinished" };
};

const asksPolar = (trialHistory: TrialHistory) =>
  trialHistory.kind === "personal" &&
  trialHistory.createdHoursAgo < WINDOW_HOURS &&
  !trialHistory.recorded &&
  trialHistory.proMonthOnSale;

const model = (trialHistory: TrialHistory): TrialView => {
  const queued = [
    `enqueue BillingTrial in billing:${ORGANIZATION_ID} as trial:${ORGANIZATION_ID} for nobody`,
  ];
  const shown = shownOf(trialHistory);
  const before = customerBefore(trialHistory);
  let rowBefore: RowView | null = null;
  if (trialHistory.recorded) rowBefore = rowOf(PAID_SUBSCRIPTION);
  if (!asksPolar(trialHistory)) {
    return {
      polarCalls: [],
      seconds: 0,
      first: { outcome: "done", row: rowBefore },
      retry: null,
      queued,
      shown,
    };
  }
  const polarCalls: Array<string> = [];
  if (before === null) polarCalls.push("create customer");
  polarCalls.push("start trial on product-pro-month");
  if (before !== null && before.subscriptions.length > 0) {
    return {
      polarCalls,
      seconds: 0,
      first: { outcome: "done", row: rowOf(PAID_SUBSCRIPTION) },
      retry: null,
      queued,
      shown,
    };
  }
  if (trialHistory.answer === "refuses") {
    return {
      polarCalls,
      seconds: 0,
      first: { outcome: "done", row: null },
      retry: null,
      queued,
      shown,
    };
  }
  if (trialHistory.listedAfterSeconds <= LISTED_WITHIN_SECONDS) {
    return {
      polarCalls,
      seconds: trialHistory.listedAfterSeconds,
      first: { outcome: "done", row: rowOf(TRIAL_SUBSCRIPTION) },
      retry: null,
      queued,
      shown,
    };
  }
  // Polar made the trial and lists it only after the job stopped looking: the job fails, and its retry is refused the
  // trial and records it.
  return {
    polarCalls: [...polarCalls, "start trial on product-pro-month"],
    seconds: LISTED_WITHIN_SECONDS,
    first: { outcome: "failed", row: null },
    retry: { outcome: "done", row: rowOf(TRIAL_SUBSCRIPTION) },
    queued,
    shown,
  };
};

const outcomeOf = (exit: Exit.Exit<void, object>) => {
  if (Exit.isSuccess(exit)) return "done";
  if (Cause.hasFails(exit.cause)) return "failed with an error";
  return "failed";
};

const rowViewOf = (
  storedSubscription: {
    readonly plan: string;
    readonly status: string;
    readonly currentPeriodEnd: Date;
  } | null,
): RowView | null => {
  if (storedSubscription === null) return null;
  return {
    plan: storedSubscription.plan,
    status: storedSubscription.status,
    currentPeriodEnd: storedSubscription.currentPeriodEnd.toISOString(),
  };
};

const storedRowOf = (
  subscription: typeof TRIAL_SUBSCRIPTION | typeof PAID_SUBSCRIPTION,
): StoredRow => ({
  plan: "pro",
  period: "month",
  status: subscription.status,
  seats: null,
  currentPeriodEnd: daysFromNow(subscription.periodEndDays).toISOString(),
  cancelAtPeriodEnd: false,
});

/** Runs one attempt of the job past every wait of its own, up to when Polar lists any trial. */
const runAttempt = Effect.fnUntraced(function* (attempt: Effect.Effect<void, object>) {
  const startedAt = yield* Clock.currentTimeMillis;
  const running = yield* Effect.forkChild(
    Effect.gen(function* () {
      const exit = yield* Effect.exit(attempt);
      return { exit, seconds: ((yield* Clock.currentTimeMillis) - startedAt) / 1000 };
    }),
  );
  yield* TestClock.adjust(`${MAX_LISTED_AFTER_SECONDS} seconds`);
  return yield* Fiber.join(running);
});

const driver = async (
  trialHistory: TrialHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const billingWorld = makeWorld(
    {
      kind: trialHistory.kind,
      ownerExists: true,
      createdDaysAgo: trialHistory.createdHoursAgo / 24,
      members: 1,
    },
    customerBefore(trialHistory),
  );
  billingWorld.trialAnswer = trialHistory.answer;
  billingWorld.trialListedAfterSeconds = trialHistory.listedAfterSeconds;
  const storedBefore = () => {
    if (trialHistory.recorded) return storedRowOf(PAID_SUBSCRIPTION);
    return null;
  };
  billingWorld.storedSubscription = storedBefore();
  billingWorld.trialJobUnfinished = trialHistory.job !== "finished";
  if (trialHistory.job === "ends during the read") {
    billingWorld.afterFirstRead = () => {
      billingWorld.trialJobUnfinished = false;
      billingWorld.storedSubscription ??= storedRowOf(TRIAL_SUBSCRIPTION);
    };
  }
  if (!trialHistory.proMonthOnSale) {
    billingWorld.catalog = PRODUCTS.filter((productSpec) => productSpec.id !== "product-pro-month");
  }
  const trialView = await runBilling(
    billingWorld,
    Effect.gen(function* () {
      const billingPlan = yield* BillingPlan;
      const { plan, trialStarting } = yield* billingPlan.shownPlanOf(ORGANIZATION_ID);
      billingWorld.storedSubscription = storedBefore();
      yield* billingPlan.queueTrial(ORGANIZATION_ID);
      const queued = [...billingWorld.events];
      billingWorld.events.length = 0;
      const { exit: firstExit, seconds } = yield* runAttempt(
        billingPlan.startTrial(ORGANIZATION_ID),
      );
      const first = {
        outcome: outcomeOf(firstExit),
        row: rowViewOf(yield* billingPlan.currentSubscription(ORGANIZATION_ID)),
      };
      let retry: TrialView["retry"] = null;
      if (Exit.isFailure(firstExit)) {
        // By now Polar lists what it made, and refuses the customer a second trial.
        const { exit: retryExit } = yield* runAttempt(billingPlan.startTrial(ORGANIZATION_ID));
        retry = {
          outcome: outcomeOf(retryExit),
          row: rowViewOf(yield* billingPlan.currentSubscription(ORGANIZATION_ID)),
        };
      }
      return {
        seconds,
        polarCalls: [...billingWorld.events],
        first,
        retry,
        queued,
        shown: { plan, trialStarting },
      };
    }),
  );
  if (isCrash(trialView)) {
    observe("crash", trialView.crashed);
    return;
  }
  observe("trial", trialView);
};

const trialOf = (observations: ReadonlyArray<Observation>) =>
  observations.find((observation) => observation.checkpoint === "trial")?.value;

const isTrialView = (value: unknown): value is TrialView =>
  typeof value === "object" && value !== null && "polarCalls" in value && "first" in value;

const compareTrial = (
  law: string,
  observations: ReadonlyArray<Observation>,
  expectedTrialView: TrialView,
  fields: (trialView: TrialView) => object,
) => {
  const actual = trialOf(observations);
  if (!isTrialView(actual)) {
    return differs("trial", law, actual, fields(expectedTrialView)) ?? pass;
  }
  return differs("trial", law, fields(actual), fields(expectedTrialView)) ?? pass;
};

const reachedStates = (trialHistory: TrialHistory) => {
  const states: Array<string> = [];
  const before = customerBefore(trialHistory);
  if (asksPolar(trialHistory)) states.push("a trial asked for");
  if (asksPolar(trialHistory) && before === null) states.push("a customer made first");
  if (trialHistory.kind === "personal" && trialHistory.createdHoursAgo === WINDOW_HOURS) {
    states.push("exactly 7 days old");
  }
  if (trialHistory.kind === "personal" && trialHistory.createdHoursAgo === WINDOW_HOURS - 1) {
    states.push("the window's last hour");
  }
  if (trialHistory.kind === "team" && trialHistory.createdHoursAgo < WINDOW_HOURS) {
    states.push("a young team");
  }
  if (trialHistory.recorded && trialHistory.kind === "personal") {
    states.push("already subscribed");
  }
  if (
    trialHistory.kind === "personal" &&
    trialHistory.createdHoursAgo < WINDOW_HOURS &&
    !trialHistory.recorded &&
    !trialHistory.proMonthOnSale
  ) {
    states.push("Pro by the month off sale");
  }
  const fresh = before === null || before.subscriptions.length === 0;
  if (asksPolar(trialHistory) && fresh && trialHistory.answer === "creates") {
    if (trialHistory.listedAfterSeconds > LISTED_WITHIN_SECONDS) states.push("a trial listed late");
    if (trialHistory.listedAfterSeconds === LISTED_WITHIN_SECONDS) {
      states.push("a trial listed at the last look");
    }
  }
  if (!trialHistory.recorded) {
    if (trialHistory.job === "unfinished") states.push("a trial starting");
    if (trialHistory.job === "finished") states.push("Free with no trial on its way");
    if (trialHistory.job === "ends during the read") states.push("a trial recorded mid-read");
  }
  if (asksPolar(trialHistory) && fresh && trialHistory.answer === "refuses") {
    states.push("a trial refused");
  }
  if (asksPolar(trialHistory) && !fresh) states.push("a paying customer without a row");
  return states;
};

const ALL_STATES = [
  "a trial asked for",
  "a customer made first",
  "exactly 7 days old",
  "the window's last hour",
  "a young team",
  "already subscribed",
  "Pro by the month off sale",
  "a trial listed late",
  "a trial listed at the last look",
  "a trial starting",
  "Free with no trial on its way",
  "a trial recorded mid-read",
  "a trial refused",
  "a paying customer without a row",
];

const asked = (trialHistory: TrialHistory): TrialHistory => ({
  ...trialHistory,
  kind: "personal",
  createdHoursAgo: 72,
  recorded: false,
  proMonthOnSale: true,
});

const constructed = [
  {
    name: "a new person's trial",
    enters: ["a trial asked for", "a customer made first"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      customer: "none",
      answer: "creates",
      listedAfterSeconds: 0,
    }),
  },
  {
    name: "exactly 7 days old",
    enters: ["exactly 7 days old"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      createdHoursAgo: WINDOW_HOURS,
    }),
  },
  {
    name: "the window's last hour",
    enters: ["the window's last hour", "a trial asked for"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      createdHoursAgo: WINDOW_HOURS - 1,
    }),
  },
  {
    name: "a team made today",
    enters: ["a young team"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      kind: "team",
      createdHoursAgo: 1,
    }),
  },
  {
    name: "already subscribed",
    enters: ["already subscribed"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      recorded: true,
    }),
  },
  {
    name: "Pro by the month off sale",
    enters: ["Pro by the month off sale"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      proMonthOnSale: false,
    }),
  },
  {
    name: "Polar lists the trial late",
    enters: ["a trial listed late", "a trial asked for"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      customer: "without a subscription",
      answer: "creates",
      listedAfterSeconds: LISTED_WITHIN_SECONDS + 1,
    }),
  },
  {
    name: "Polar lists the trial at the last look",
    enters: ["a trial listed at the last look", "a trial asked for"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      customer: "without a subscription",
      answer: "creates",
      listedAfterSeconds: LISTED_WITHIN_SECONDS,
    }),
  },
  {
    name: "a page opened while the trial starts",
    enters: ["a trial starting"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      job: "unfinished",
    }),
  },
  {
    name: "a page opened on Free",
    enters: ["Free with no trial on its way"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      job: "finished",
    }),
  },
  {
    name: "the trial recorded while a page reads its plan",
    enters: ["a trial recorded mid-read"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      job: "ends during the read",
    }),
  },
  {
    name: "a customer who had a trial",
    enters: ["a trial refused"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      customer: "without a subscription",
      answer: "refuses",
    }),
  },
  {
    name: "paying before sbx recorded it",
    enters: ["a paying customer without a row"],
    build: (trialHistory: TrialHistory): TrialHistory => ({
      ...asked(trialHistory),
      customer: "paying",
    }),
  },
];

const histories = {
  arbitrary: historyArbitrary,
  states: ALL_STATES,
  runs: 20,
  bases: 2,
  fixedSeeds: [1],
  constructed,
};

const OWNS = ["apps/server/src/billing/BillingPlan.ts"];

const corruptTrial = (
  trace: ReadonlyArray<Observation>,
  corrupt: (trialView: TrialView) => TrialView,
): ReadonlyArray<Observation> =>
  trace.map((observation) => {
    if (observation.checkpoint !== "trial" || !isTrialView(observation.value)) return observation;
    return { ...observation, value: corrupt(observation.value) };
  });

oracleProperty({
  id: "billing-trial/asked",
  owns: OWNS,
  law: {
    statement:
      "For every organization, moment and Polar customer, the trial job asks Polar for a Pro subscription by the month exactly when the organization is personal, younger than 7 days, has no recorded subscription, and Pro by the month is on sale; and it makes the Polar customer first exactly when Polar has none.",
    authority:
      "docs/design.md, Billing: 'A person's own organization starts on a 7-day Pro trial without a card'; 'the hourly reconcile queues one for every personal organization younger than 7 days without a subscription'; 'The job makes the Polar customer and calls Create Subscription on Pro'; 'A team has no trial, since it is bought'. BillingPlan.ts, startTrial: 'Pro without a card … for a personal organization in its trial window that has none'; TRIAL_WINDOW_DAYS = 7.",
    limits:
      "Which monthly Pro product is chosen among several on sale is not varied: there is one.",
  },
  histories,
  model,
  reached: (trialHistory) => reachedStates(trialHistory),
  driver,
  check: (_trialHistory, observations, expected) =>
    compareTrial("asked", observations, expected, (trialView) => ({
      polarCalls: trialView.polarCalls,
    })),
  calibrations: [
    {
      name: "a team asked for a trial",
      law: "asked",
      history: { constructed: "a team made today" },
      corrupt: (trace) =>
        corruptTrial(trace, (trialView) => ({
          ...trialView,
          polarCalls: ["start trial on product-pro-month"],
        })),
    },
  ],
});

oracleProperty({
  id: "billing-trial/recorded",
  owns: OWNS,
  law: {
    statement:
      "For every trial job, afterwards the row is what Polar's customer state then says (a trial Polar made is Pro, trialing, until the trial ends); a trial Polar's state lists within 5 seconds of making it is recorded by that same job in the second it is listed, a job with no new trial to look for ends at once, and one it lists later fails the job, whose retry, which Polar refuses, records the trial.",
    authority:
      "docs/design.md, Billing: 'The subscription is trialing and recorded like any other'; 'syncSubscription ── subscriptions row: Pro, trialing, current_period_end = trial end'. BillingPlan.ts, startTrial: 'then recorded, so the plan changes at once. Polar refuses a customer who had a trial, so sending it again starts nothing and only records it'; 'Polar's customer state lags the subscription just made by a second or two. One it still doesn't list fails the job, whose retry is refused the trial (409) and syncs again'; TRIAL_LISTED_CHECKS = 5, a second apart.",
    limits: "The retry is run once, after Polar lists the trial.",
  },
  histories,
  model,
  reached: (trialHistory) => reachedStates(trialHistory),
  driver,
  check: (_trialHistory, observations, expected) =>
    compareTrial("recorded", observations, expected, (trialView) => ({
      first: trialView.first,
      seconds: trialView.seconds,
      retry: trialView.retry,
    })),
  calibrations: [
    {
      name: "a trial listed late recorded as Free and done",
      law: "recorded",
      history: { constructed: "Polar lists the trial late" },
      corrupt: (trace) =>
        corruptTrial(trace, (trialView) => ({
          ...trialView,
          first: { outcome: "done", row: null },
          retry: null,
        })),
    },
  ],
});

oracleProperty({
  id: "billing-trial/queued",
  owns: OWNS,
  law: {
    statement:
      "For every personal organization, queueing its trial stores one BillingTrial job in the organization's billing queue, keyed by the organization so a second queueing stores no second job, and parked for nobody.",
    authority:
      "docs/design.md, Billing: 'personal organization created (Auth.ensurePersonalOrganization) ── BillingPlan.queueTrial └─ outbox: BillingTrial in billing:<organization id>'. messages.ts: 'Starts a personal organization's free trial at Polar; one per organization'. AGENTS.md, Workflows: 'Enqueuing the same kind and deduplication key in a queue twice stores one job'.",
    limits: "That the outbox stores one job per key is the outbox's.",
  },
  histories: {
    ...histories,
    states: ["a trial asked for", "a customer made first"],
    measured: ALL_STATES.filter(
      (state) => state !== "a trial asked for" && state !== "a customer made first",
    ),
    constructed: constructed.slice(0, 1),
  },
  model,
  reached: (trialHistory) => reachedStates(trialHistory),
  driver,
  check: (_trialHistory, observations, expected) =>
    compareTrial("queued", observations, expected, (trialView) => ({
      queued: trialView.queued,
    })),
  calibrations: [
    {
      name: "a trial queued in another queue",
      law: "queued",
      history: { constructed: "a new person's trial" },
      corrupt: (trace) =>
        corruptTrial(trace, (trialView) => ({ ...trialView, queued: ["enqueue elsewhere"] })),
    },
  ],
});

oracleProperty({
  id: "billing-trial/shown",
  owns: OWNS,
  law: {
    statement:
      "For every organization and every moment its plan is read, the trial is starting exactly while the organization's own BillingTrial job is unfinished and no subscription is recorded; a job that records the trial and ends during the read shows as the trial's plan, never as Free with no trial starting.",
    authority:
      "docs/design.md, Billing: 'until it is recorded, the plan says that the trial is starting'. BillingPlan.ts, shownPlanOf: 'The job is read before the plan, so a trial recorded in between shows as the plan it gave, never as Free'.",
    limits:
      "The read is two statements, so the job can end only between them; the hourly reconcile's jobs, under other keys, don't count as starting.",
  },
  histories,
  model,
  reached: (trialHistory) => reachedStates(trialHistory),
  driver,
  check: (_trialHistory, observations, expected) =>
    compareTrial("shown", observations, expected, (trialView) => ({ shown: trialView.shown })),
  calibrations: [
    {
      name: "Free with no trial starting while the job runs",
      law: "shown",
      history: { constructed: "a page opened while the trial starts" },
      corrupt: (trace) =>
        corruptTrial(trace, (trialView) => ({
          ...trialView,
          shown: { plan: "free", trialStarting: false },
        })),
    },
  ],
});
