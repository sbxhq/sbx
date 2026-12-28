/**
 * This oracle owns when a person may delete their account: `accountDeletionRefusalOf` in the
 * contract, which `AccountDeletion.deleteAccount` asks before anything goes, and
 * `paidPlanRefusalOf`, the part the deletion dialog shows before the email is sent.
 *
 * ```ts
 * accountDeletionRefusalOf({ teamNames: [], personalPlans: [] })                 // → null: the account goes
 * accountDeletionRefusalOf({ teamNames: ["Acme"], personalPlans: [] })           // → "You are still in Acme. …"
 * accountDeletionRefusalOf({ teamNames: [], personalPlans: [pro, active] })      // → "Your personal organization still pays for Pro. …"
 * accountDeletionRefusalOf({ teamNames: [], personalPlans: [pro, canceled] })    // → null: it ends with its period
 * ```
 *
 * A person on a Pro trial, or with Pro canceled, deletes their account: is that refused like an
 * active Pro? No: a trial costs nothing and a canceled plan charges nothing again, so only a plan
 * that renews holds the account back. A team holds it back whatever its plan, since a deletion
 * decides nothing for a team.
 *
 * Two parts decide it. The teams: any team the person is still in. The personal plans: whether one
 * of them renews (active and not canceled).
 *
 * The law. For every set of teams the person is in and every set of their personal plans, the
 * account may be deleted exactly when they are in no team and none of those plans renews; a
 * refusal names every team first, and otherwise the plan that renews. Decision by Batuhan Cakir
 * (GitHub Batuhan1999), 2026-12-28; docs/design.md, "Deleting an account".
 *
 * The model reads the team names and each plan's kind, and writes the rule as that section states
 * it. Histories enumerate up to two teams and up to two personal plans of every plan and kind. The
 * driver runs the real rules and observes their answers.
 *
 * Limits: that a refused deletion changes nothing (the check comes before the first write in
 * `deleteAccount`) reads the database and isn't driven here; the link a deletion needs is
 * `AccountDeletion`'s, judged by none of these laws.
 */
import { type Plan, Plans } from "@sbx/contract";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";

import { loadOwned } from "./access-fakes.ts";

/** What a rule answered: its refusal, "allowed" for null, and anything else as it is. */
const answerOf = (refusal: string | null | undefined) => {
  if (refusal === null) return "allowed";
  if (refusal === undefined) return "no answer (undefined)";
  return refusal;
};

const KINDS = ["renewing", "canceled", "trial"] as const;
type PlanKind = (typeof KINDS)[number];

/** docs/design.md, Billing: a personal organization is on Free or Pro. */
const PERSONAL_PLANS: ReadonlyArray<Plan> = [Plans.Free, Plans.Pro];
const PLAN_WORDS: { readonly [Name in Plan]: string } = {
  [Plans.Free]: "Free",
  [Plans.Pro]: "Pro",
  [Plans.Team]: "Team",
};

type PersonalPlan = { readonly plan: Plan; readonly kind: PlanKind };
type AccountState = {
  readonly teamNames: ReadonlyArray<string>;
  readonly personalPlans: ReadonlyArray<PersonalPlan>;
};

const TEAM_SETS: ReadonlyArray<ReadonlyArray<string>> = [[], ["Acme"], ["Acme", "Northwind"]];
const ONE_PLAN: ReadonlyArray<PersonalPlan> = PERSONAL_PLANS.flatMap((plan) =>
  KINDS.map((kind) => ({ plan, kind })),
);
const PLAN_SETS: ReadonlyArray<ReadonlyArray<PersonalPlan>> = [
  [],
  ...ONE_PLAN.map((personalPlan) => [personalPlan]),
  ...ONE_PLAN.flatMap((first) => ONE_PLAN.map((second) => [first, second])),
];

const enumerated: ReadonlyArray<AccountState> = TEAM_SETS.flatMap((teamNames) =>
  PLAN_SETS.map((personalPlans) => ({ teamNames, personalPlans })),
);

const STATUSES: { readonly [Kind in PlanKind]: string } = {
  renewing: "active",
  canceled: "active",
  trial: "trialing",
};

const subscriptionOf = (personalPlan: PersonalPlan) => ({
  plan: personalPlan.plan,
  status: STATUSES[personalPlan.kind],
  cancelAtPeriodEnd: personalPlan.kind === "canceled",
});

/** docs/design.md, "Deleting an account": teams first, then a plan that would charge again. */
const refusalOf = (accountState: AccountState) => {
  if (accountState.teamNames.length > 0) {
    return `You are still in ${accountState.teamNames.join(", ")}. Leave each team first, or delete the ones you are the last member of.`;
  }
  return paidRefusalOf(accountState);
};

const paidRefusalOf = (accountState: AccountState) => {
  const renewing = accountState.personalPlans.find(
    (personalPlan) => personalPlan.kind === "renewing",
  );
  if (renewing === undefined) return "allowed";
  return `Your personal organization still pays for ${PLAN_WORDS[renewing.plan]}. Cancel it under Plan and billing first; you can delete your account right after.`;
};

const driver = async (
  accountState: AccountState,
  observe: (checkpoint: string, value: string) => void,
) => {
  const contract = await loadOwned(() => import("@sbx/contract"));
  if ("crashed" in contract) {
    observe("deletion", contract.crashed);
    observe("dialog", contract.crashed);
    return;
  }
  const personalPlans = accountState.personalPlans.map(subscriptionOf);
  try {
    observe(
      "deletion",
      answerOf(
        contract.accountDeletionRefusalOf({ teamNames: accountState.teamNames, personalPlans }),
      ),
    );
    observe("dialog", answerOf(contract.paidPlanRefusalOf(personalPlans)));
  } catch (error) {
    observe("deletion", `crashed: ${String(error)}`);
  }
};

const seenAt = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value ?? null;

const labelOf = (accountState: AccountState) =>
  `teams [${accountState.teamNames.join(", ")}], plans [${accountState.personalPlans.map((personalPlan) => `${personalPlan.plan} ${personalPlan.kind}`).join(", ")}]`;

oracleProperty({
  id: "account-deletion/refusal",
  owns: [
    "packages/contract/src/account/accountDeletion.ts",
    "packages/contract/src/organization/teamExit.ts#planRenews",
  ],
  law: {
    statement:
      "For every set of teams the person is in and every set of their personal plans, the account may be deleted exactly when they are in no team and none of those plans renews (active and not canceled); a refusal names every team, in order, when there is one, and otherwise the plan that renews; and the dialog's own warning, before the email, is that plan refusal alone.",
    authority:
      "Decision by Batuhan Cakir (GitHub Batuhan1999), 2026-12-28: an account can't go while its person is in a team, and they leave or delete each first. docs/design.md, 'Deleting an account': refused while in a team or while the personal plan renews; 'Billing': a trial costs nothing.",
    limits:
      "That a refusal changes nothing is AccountDeletion's order of writes, which reads the database and isn't driven here.",
  },
  histories: {
    enumerated,
    states: [
      "nothing holds it back",
      "a team holds it back",
      "a renewing plan holds it back",
      "a team and a renewing plan",
      "only canceled or trial plans",
    ],
  },
  label: labelOf,
  model: (accountState) => ({
    deletion: refusalOf(accountState),
    dialog: paidRefusalOf(accountState),
  }),
  reached: (accountState) => {
    const inTeam = accountState.teamNames.length > 0;
    const renews = accountState.personalPlans.some(
      (personalPlan) => personalPlan.kind === "renewing",
    );
    if (inTeam && renews) return ["a team and a renewing plan"];
    if (inTeam) return ["a team holds it back"];
    if (renews) return ["a renewing plan holds it back"];
    if (accountState.personalPlans.length > 0) return ["only canceled or trial plans"];
    return ["nothing holds it back"];
  },
  driver,
  check: (_accountState, observations, expected) =>
    differs("deletion", "refusal", seenAt(observations, "deletion"), expected.deletion) ??
    differs("dialog", "refusal", seenAt(observations, "dialog"), expected.dialog) ??
    pass,
  calibrations: [
    {
      name: "a trial held against the account",
      law: "refusal",
      history: { enumerated: "teams [], plans [pro trial]" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "deletion") return observation;
          return { ...observation, value: "Your personal organization still pays for Pro." };
        }),
    },
    {
      name: "a team let go",
      law: "refusal",
      history: { enumerated: "teams [Acme], plans []" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "deletion") return observation;
          return { ...observation, value: "allowed" };
        }),
    },
  ],
});
