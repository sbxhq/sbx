/**
 * This oracle owns what an organization's plan lets it do at the moment something starts: running
 * one more sandbox, adding a repository, letting one more person in, and using a paid feature,
 * checked on what `BillingPlan`'s `allowRunningSandbox`, `allowRepository`, `memberRefusal`,
 * `includes` and `allowFeature` answer. It owns `apps/server/src/billing/BillingPlan.ts`.
 *
 * ```ts
 * allowRunningSandbox(pro, countRunning = 9)   // → allowed; with 10 → RunningSandboxLimitReached { plan: "pro", limit: 10 }
 * allowRepository(team, countRepositories = 500) // → allowed: Team has no repository limit
 * memberRefusal(team with 5 seats, 5 members)  // → a refusal: every seat is taken
 * allowFeature(free, "codingAgents")           // → PlanFeatureNotIncluded { plan: "free", feature: "codingAgents" }
 * allowRunningSandbox(org, count)              // → the organization's row locked before count runs
 * ```
 *
 * The count a start is checked against is of the organization's other sandboxes, this one aside: so
 * does a Pro organization with nine running start its tenth, and with ten its eleventh? And when
 * Polar's portal lowers a team's seats below its members, may anyone else join?
 *
 * Two parts decide it. The plan is the recorded subscription's, Free without one. The table of
 * limits is design.md's: Free runs 1 sandbox, has 1 repository and 1 member and no paid features;
 * Pro runs 10, has 3 repositories and 1 member; Team runs 100, has any number of repositories and as
 * many members as its seats; Pro and Team have coding agents, pull request sandboxes and private
 * previews.
 *
 * For every plan and every number of the organization's other running sandboxes, a start is allowed
 * exactly when that number is below the plan's running limit, and a refusal names the plan and the
 * limit (design.md, Billing: "count the organization's running sandboxes, this one aside ─▶
 * RunningSandboxLimitReached (402)"). For every plan and number of repositories, adding one is
 * allowed exactly when the number is below the plan's repository limit, Team's being none. For every
 * running or repository check, the organization's row is locked before the count is taken
 * (AGENTS.md: "Limits are checked inside the transaction … with the organization's row locked").
 * For every plan, seats and members, one more person may join exactly when the members are fewer
 * than the seats on a plan that pays per seat, or than the plan's members otherwise (design.md,
 * Seats: "Polar's customer portal can lower it below that, which only stops new members"). For
 * every plan and feature, the feature is included exactly on Pro and Team, and `allowFeature`
 * refuses it otherwise naming the plan and the feature.
 *
 * The model is design.md's table, written here, not read from `PLAN_LIMITS`. The driver records the
 * plan as Polar's sync leaves it (a `subscriptions` row, or none for Free) and calls the real
 * `BillingPlan` with a count that records when it runs. Histories vary the plan, seats, the counts
 * (concentrated at each limit) and the feature; constructed histories put each count on its limit.
 *
 * Limits: the oracle checks `BillingPlan`'s answers to the counts it is given; which sandboxes
 * `SandboxStore` counts and when it calls these checks are its own. The refusal's message is copy and
 * is not compared.
 */
import {
  PlanFeatureNotIncluded,
  type RepositoryLimitReached,
  type RunningSandboxLimitReached,
} from "@sbx/contract";
import { BillingPlan } from "@sbx/server/billing/BillingPlan";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as fc from "fast-check";

import {
  daysFromNow,
  isCrash,
  makeWorld,
  ORGANIZATION_ID,
  type OrganizationKind,
  runBilling,
} from "./billing-harness.ts";

/** design.md, Billing: the table of plans. `null` is no limit; Team's members are its seats. */
const TABLE = {
  free: { runningSandboxes: 1, repositories: 1, members: 1, paidFeatures: false },
  pro: { runningSandboxes: 10, repositories: 3, members: 1, paidFeatures: true },
  team: { runningSandboxes: 100, repositories: null, members: "seats", paidFeatures: true },
} as const;

const FEATURES = ["privatePreviews", "pullRequestSandboxes", "codingAgents"] as const;

const nearLimits = fc.oneof(
  fc.integer({ min: 0, max: 4 }),
  fc.integer({ min: 8, max: 12 }),
  fc.integer({ min: 97, max: 103 }),
  fc.integer({ min: 0, max: 600 }),
);

const historyArbitrary = fc.record({
  plan: fc.constantFrom("free", "pro", "team"),
  period: fc.constantFrom("month", "year"),
  status: fc.constantFrom("active", "trialing"),
  seats: fc.integer({ min: 1, max: 12 }),
  running: nearLimits,
  repositories: nearLimits,
  members: fc.integer({ min: 0, max: 14 }),
  feature: fc.constantFrom(...FEATURES),
});
type LimitsHistory = typeof historyArbitrary extends fc.Arbitrary<infer History> ? History : never;

type Refusal = {
  readonly tag: string;
  readonly plan: string;
  readonly limit: number | null;
  readonly feature: string | null;
};

type LimitsView = {
  readonly running: Refusal | null;
  readonly repository: Refusal | null;
  readonly member: "refused" | "allowed";
  readonly included: boolean;
  readonly feature: Refusal | null;
  /** The order the lock and the counts ran in. */
  readonly order: ReadonlyArray<string>;
};

const memberLimitOf = (limitsHistory: LimitsHistory) => {
  const members = TABLE[limitsHistory.plan].members;
  if (members === "seats") return limitsHistory.seats;
  return members;
};

const model = (limitsHistory: LimitsHistory): LimitsView => {
  const limits = TABLE[limitsHistory.plan];
  let running: Refusal | null = null;
  if (limitsHistory.running >= limits.runningSandboxes) {
    running = {
      tag: "RunningSandboxLimitReached",
      plan: limitsHistory.plan,
      limit: limits.runningSandboxes,
      feature: null,
    };
  }
  let repository: Refusal | null = null;
  if (limits.repositories !== null && limitsHistory.repositories >= limits.repositories) {
    repository = {
      tag: "RepositoryLimitReached",
      plan: limitsHistory.plan,
      limit: limits.repositories,
      feature: null,
    };
  }
  let feature: Refusal | null = null;
  if (!limits.paidFeatures) {
    feature = {
      tag: "PlanFeatureNotIncluded",
      plan: limitsHistory.plan,
      limit: null,
      feature: limitsHistory.feature,
    };
  }
  let member: LimitsView["member"] = "allowed";
  if (limitsHistory.members >= memberLimitOf(limitsHistory)) member = "refused";
  return {
    running,
    repository,
    member,
    included: limits.paidFeatures,
    feature,
    order: [
      `lock ${ORGANIZATION_ID}`,
      "count running",
      `lock ${ORGANIZATION_ID}`,
      "count repositories",
    ],
  };
};

type LimitError = PlanFeatureNotIncluded | RepositoryLimitReached | RunningSandboxLimitReached;

const refusalOf = (exit: Exit.Exit<void, LimitError>): Refusal | null => {
  if (Exit.isSuccess(exit)) return null;
  const refusal = Cause.findErrorOption(exit.cause);
  if (Option.isNone(refusal)) return { tag: "defect", plan: "", limit: null, feature: null };
  const limitError = refusal.value;
  if (limitError instanceof PlanFeatureNotIncluded) {
    return {
      tag: limitError._tag,
      plan: limitError.plan,
      limit: null,
      feature: limitError.feature,
    };
  }
  return { tag: limitError._tag, plan: limitError.plan, limit: limitError.limit, feature: null };
};

const driver = async (
  limitsHistory: LimitsHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  let kind: OrganizationKind = "personal";
  if (limitsHistory.plan === "team") kind = "team";
  const billingWorld = makeWorld(
    {
      kind,
      ownerExists: true,
      createdDaysAgo: 30,
      members: limitsHistory.members,
    },
    null,
  );
  if (limitsHistory.plan !== "free") {
    let seats: number | null = null;
    if (limitsHistory.plan === "team") seats = limitsHistory.seats;
    billingWorld.storedSubscription = {
      plan: limitsHistory.plan,
      period: limitsHistory.period,
      status: limitsHistory.status,
      seats,
      currentPeriodEnd: daysFromNow(30).toISOString(),
      cancelAtPeriodEnd: false,
    };
  }
  const counted = (name: string, count: number) =>
    Effect.sync(() => {
      billingWorld.events.push(name);
      return count;
    });
  const limitsView = await runBilling(
    billingWorld,
    Effect.gen(function* () {
      const billingPlan = yield* BillingPlan;
      const running = yield* Effect.exit(
        billingPlan.allowRunningSandbox(
          ORGANIZATION_ID,
          counted("count running", limitsHistory.running),
        ),
      );
      const repository = yield* Effect.exit(
        billingPlan.allowRepository(
          ORGANIZATION_ID,
          counted("count repositories", limitsHistory.repositories),
        ),
      );
      const memberRefusal = yield* billingPlan.memberRefusal(ORGANIZATION_ID);
      const included = yield* billingPlan.includes(ORGANIZATION_ID, limitsHistory.feature);
      const feature = yield* Effect.exit(
        billingPlan.allowFeature(ORGANIZATION_ID, limitsHistory.feature),
      );
      let member: LimitsView["member"] = "allowed";
      if (memberRefusal !== null) member = "refused";
      return {
        running: refusalOf(running),
        repository: refusalOf(repository),
        member,
        included,
        feature: refusalOf(feature),
        order: [...billingWorld.events],
      };
    }),
  );
  if (isCrash(limitsView)) {
    observe("crash", limitsView.crashed);
    return;
  }
  observe("limits", limitsView);
};

const limitsOf = (observations: ReadonlyArray<Observation>) =>
  observations.find((observation) => observation.checkpoint === "limits")?.value;

const isLimitsView = (value: unknown): value is LimitsView =>
  typeof value === "object" && value !== null && "running" in value && "order" in value;

const compareLimits = (
  law: string,
  observations: ReadonlyArray<Observation>,
  expectedLimitsView: LimitsView,
  fields: (limitsView: LimitsView) => object,
) => {
  const actual = limitsOf(observations);
  if (!isLimitsView(actual)) {
    return differs("limits", law, actual, fields(expectedLimitsView)) ?? pass;
  }
  return differs("limits", law, fields(actual), fields(expectedLimitsView)) ?? pass;
};

const reachedStates = (limitsHistory: LimitsHistory) => {
  const states: Array<string> = [];
  const limits = TABLE[limitsHistory.plan];
  if (limitsHistory.running === limits.runningSandboxes - 1) states.push("the last running place");
  if (limitsHistory.running === limits.runningSandboxes) states.push("running at the limit");
  if (limits.repositories !== null && limitsHistory.repositories === limits.repositories - 1) {
    states.push("the last repository");
  }
  if (limits.repositories !== null && limitsHistory.repositories === limits.repositories) {
    states.push("repositories at the limit");
  }
  if (limits.repositories === null && limitsHistory.repositories > 3) {
    states.push("Team's repositories past Pro's");
  }
  const memberLimit = memberLimitOf(limitsHistory);
  if (limitsHistory.plan === "team" && limitsHistory.members === memberLimit) {
    states.push("every seat taken");
  }
  if (limitsHistory.plan === "team" && limitsHistory.members > memberLimit) {
    states.push("seats lowered below the members");
  }
  if (limitsHistory.plan === "team" && limitsHistory.members === memberLimit - 1) {
    states.push("the last seat");
  }
  if (limitsHistory.plan !== "team" && limitsHistory.members === 1) {
    states.push("a one-person plan with its person");
  }
  if (limitsHistory.plan === "free") states.push("a feature on Free");
  return states;
};

const ALL_STATES = [
  "the last running place",
  "running at the limit",
  "the last repository",
  "repositories at the limit",
  "Team's repositories past Pro's",
  "every seat taken",
  "seats lowered below the members",
  "the last seat",
  "a one-person plan with its person",
  "a feature on Free",
];

const historiesFor = (
  required: ReadonlyArray<string>,
  constructed: ReadonlyArray<{
    readonly name: string;
    readonly enters: ReadonlyArray<string>;
    readonly build: (limitsHistory: LimitsHistory) => LimitsHistory;
  }>,
) => ({
  arbitrary: historyArbitrary,
  states: required,
  measured: ALL_STATES.filter((state) => !required.includes(state)),
  runs: 30,
  bases: 2,
  fixedSeeds: [1],
  constructed,
});

const OWNS = ["apps/server/src/billing/BillingPlan.ts"];

const corruptLimits = (
  trace: ReadonlyArray<Observation>,
  corrupt: (limitsView: LimitsView) => LimitsView,
): ReadonlyArray<Observation> =>
  trace.map((observation) => {
    if (observation.checkpoint !== "limits" || !isLimitsView(observation.value)) return observation;
    return { ...observation, value: corrupt(observation.value) };
  });

oracleProperty({
  id: "billing-limits/running-sandboxes",
  owns: OWNS,
  law: {
    statement:
      "For every plan and every number of the organization's other sandboxes that run or are on their way to running, starting one more is allowed exactly when that number is below the plan's running limit (Free 1, Pro 10, Team 100), and a refusal is RunningSandboxLimitReached naming the plan and that limit.",
    authority:
      "docs/design.md, Billing: the plans' table (running sandboxes 1, 10, 100) and 'count the organization's running sandboxes, this one aside ─▶ RunningSandboxLimitReached (402)'. BillingPlan.ts, allowRunningSandbox: 'countRunning: the organization's sandboxes that run or are starting, besides this one'.",
    limits: "The refusal's message is copy and isn't compared.",
  },
  histories: historiesFor(
    ["the last running place", "running at the limit"],
    [
      {
        name: "Pro's tenth sandbox",
        enters: ["the last running place"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "pro", running: 9 }),
      },
      {
        name: "Team's hundred-and-first sandbox",
        enters: ["running at the limit"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "team", running: 100 }),
      },
      {
        name: "Free's second sandbox",
        enters: ["running at the limit"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "free", running: 1 }),
      },
    ],
  ),
  model,
  reached: (limitsHistory) => reachedStates(limitsHistory),
  driver,
  check: (_limitsHistory, observations, expected) =>
    compareLimits("running sandboxes", observations, expected, (limitsView) => ({
      running: limitsView.running,
    })),
  calibrations: [
    {
      name: "the tenth sandbox refused",
      law: "running sandboxes",
      history: { constructed: "Pro's tenth sandbox" },
      corrupt: (trace) =>
        corruptLimits(trace, (limitsView) => ({
          ...limitsView,
          running: { tag: "RunningSandboxLimitReached", plan: "pro", limit: 10, feature: null },
        })),
    },
  ],
});

oracleProperty({
  id: "billing-limits/repositories",
  owns: OWNS,
  law: {
    statement:
      "For every plan and every number of the organization's repositories, adding one is allowed exactly when that number is below the plan's repository limit (Free 1, Pro 3, Team none), and a refusal is RepositoryLimitReached naming the plan and that limit.",
    authority:
      "docs/design.md, Billing: the plans' table (repositories 1, 3, unlimited) and 'Repository.add ─▶ BillingPlan.allowRepository … ─▶ RepositoryLimitReached (402)'.",
    limits: "The refusal's message is copy and isn't compared.",
  },
  histories: historiesFor(
    ["the last repository", "repositories at the limit", "Team's repositories past Pro's"],
    [
      {
        name: "Pro's third repository",
        enters: ["the last repository"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "pro", repositories: 2 }),
      },
      {
        name: "Pro's fourth repository",
        enters: ["repositories at the limit"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "pro", repositories: 3 }),
      },
      {
        name: "Team's five-hundredth repository",
        enters: ["Team's repositories past Pro's"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "team", repositories: 500 }),
      },
    ],
  ),
  model,
  reached: (limitsHistory) => reachedStates(limitsHistory),
  driver,
  check: (_limitsHistory, observations, expected) =>
    compareLimits("repositories", observations, expected, (limitsView) => ({
      repository: limitsView.repository,
    })),
  calibrations: [
    {
      name: "Team's repositories limited",
      law: "repositories",
      history: { constructed: "Team's five-hundredth repository" },
      corrupt: (trace) =>
        corruptLimits(trace, (limitsView) => ({
          ...limitsView,
          repository: { tag: "RepositoryLimitReached", plan: "team", limit: 3, feature: null },
        })),
    },
  ],
});

oracleProperty({
  id: "billing-limits/locked-count",
  owns: OWNS,
  law: {
    statement:
      "For every running-sandbox or repository check, the organization's own row is locked before the count it is checked against is taken.",
    authority:
      "AGENTS.md, Billing: 'Limits are checked inside the transaction that starts a sandbox … or adds a repository, with the organization's row locked (AuthStore.lockOrganization)'. BillingPlan.ts, countLocked: 'Counts with the organization's row locked … two at once can't both take the plan's last place'.",
    limits:
      "That the lock and the count share the caller's transaction is the caller's; here the lock is the order of calls.",
  },
  histories: historiesFor(
    ["running at the limit"],
    [
      {
        name: "a start at the limit",
        enters: ["running at the limit"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "pro", running: 10 }),
      },
    ],
  ),
  model,
  reached: (limitsHistory) => reachedStates(limitsHistory),
  driver,
  check: (_limitsHistory, observations, expected) =>
    compareLimits("locked count", observations, expected, (limitsView) => ({
      order: limitsView.order,
    })),
  calibrations: [
    {
      name: "counted before the lock",
      law: "locked count",
      history: { constructed: "a start at the limit" },
      corrupt: (trace) =>
        corruptLimits(trace, (limitsView) => ({
          ...limitsView,
          order: [
            "count running",
            `lock ${ORGANIZATION_ID}`,
            `lock ${ORGANIZATION_ID}`,
            "count repositories",
          ],
        })),
    },
  ],
});

oracleProperty({
  id: "billing-limits/members",
  owns: OWNS,
  law: {
    statement:
      "For every plan, number of seats and number of members, one more person may join exactly when the members are fewer than the seats on a plan that pays per seat (Team), or fewer than the plan's members otherwise (Free 1, Pro 1).",
    authority:
      "docs/design.md, Billing: the plans' table (members 1, 1, its seats); Seats: 'Every member takes one seat … Polar's customer portal can lower it below that, which only stops new members until seats are added again'. BillingPlan.ts, memberRefusal: 'a plan that pays per seat has room for as many members as it has seats, any other for its members'.",
    limits: "The refusal's text is copy and isn't compared, only whether there is one.",
  },
  histories: historiesFor(
    [
      "every seat taken",
      "seats lowered below the members",
      "the last seat",
      "a one-person plan with its person",
    ],
    [
      {
        name: "every seat taken",
        enters: ["every seat taken"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "team", seats: 5, members: 5 }),
      },
      {
        name: "seats lowered in the portal",
        enters: ["seats lowered below the members"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "team", seats: 3, members: 6 }),
      },
      {
        name: "the last seat",
        enters: ["the last seat"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "team", seats: 8, members: 7 }),
      },
      {
        name: "Pro's one person",
        enters: ["a one-person plan with its person"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "pro", members: 1 }),
      },
    ],
  ),
  model,
  reached: (limitsHistory) => reachedStates(limitsHistory),
  driver,
  check: (_limitsHistory, observations, expected) =>
    compareLimits("members", observations, expected, (limitsView) => ({
      member: limitsView.member,
    })),
  calibrations: [
    {
      name: "the last seat refused",
      law: "members",
      history: { constructed: "the last seat" },
      corrupt: (trace) =>
        corruptLimits(trace, (limitsView) => ({ ...limitsView, member: "refused" })),
    },
  ],
});

oracleProperty({
  id: "billing-limits/features",
  owns: OWNS,
  law: {
    statement:
      "For every plan and every paid feature (private previews, pull request sandboxes, coding agents), the plan includes it exactly when it is Pro or Team, and allowFeature refuses it otherwise with PlanFeatureNotIncluded naming the plan and the feature.",
    authority:
      "docs/design.md, Billing: the plans' table ('Agents, PR sandboxes, private previews': Free no, Pro yes, Team yes); Gates: 'PlanFeatureNotIncluded (402) refuses an agent account, a pull request sandbox setting other than off, and organization-only previews on a plan without them'.",
    limits: "The refusal's message is copy and isn't compared.",
  },
  histories: historiesFor(
    ["a feature on Free"],
    [
      {
        name: "coding agents on Free",
        enters: ["a feature on Free"],
        build: (limitsHistory) => ({ ...limitsHistory, plan: "free", feature: "codingAgents" }),
      },
    ],
  ),
  model,
  reached: (limitsHistory) => reachedStates(limitsHistory),
  driver,
  check: (_limitsHistory, observations, expected) =>
    compareLimits("features", observations, expected, (limitsView) => ({
      included: limitsView.included,
      feature: limitsView.feature,
    })),
  calibrations: [
    {
      name: "a feature on Free let through",
      law: "features",
      history: { constructed: "coding agents on Free" },
      corrupt: (trace) =>
        corruptLimits(trace, (limitsView) => ({ ...limitsView, included: true, feature: null })),
    },
  ],
});
