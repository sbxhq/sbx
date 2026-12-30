import { type Plan, PLAN_LIMITS, PlanFeature, Plans } from "@sbx/contract";

const FEATURE_NAMES: { readonly [Name in PlanFeature]: string } = {
  privatePreviews: "Private previews",
  pullRequestSandboxes: "Pull request sandboxes",
  codingAgents: "Coding agents",
};

/** What a paid plan adds to Free, a line each. */
export const planAdditionsOf = (plan: Plan) => [
  `${PLAN_LIMITS[plan].runningSandboxes} running sandboxes`,
  ...PlanFeature.literals
    .filter((feature) => PLAN_LIMITS[plan][feature] && !PLAN_LIMITS[Plans.Free][feature])
    .map((feature) => FEATURE_NAMES[feature]),
];
