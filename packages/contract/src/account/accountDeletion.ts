import { type Plan, PLAN_NAMES } from "../billing/fields.ts";
import { planRenews } from "../organization/teamExit.ts";

/** A personal organization's plan, as the rules below read it. */
type PersonalPlan = {
  readonly plan: Plan;
  readonly status: string;
  readonly cancelAtPeriodEnd: boolean;
};

/** Why the person's own plan holds their account back: it would charge again. Null when none does. */
export const paidPlanRefusalOf = (personalPlans: ReadonlyArray<PersonalPlan>) => {
  const renewingPlan = personalPlans.find(planRenews);
  if (renewingPlan === undefined) return null;
  return `Your personal organization still pays for ${PLAN_NAMES[renewingPlan.plan]}. Cancel it under Plan and billing first; you can delete your account right after.`;
};

/**
 * Why the account can't be deleted yet, or null when it can. A deletion decides nothing for a
 * team, so the person leaves or deletes each one first, and it charges nothing again.
 */
export const accountDeletionRefusalOf = (accountDeletion: {
  readonly teamNames: ReadonlyArray<string>;
  readonly personalPlans: ReadonlyArray<PersonalPlan>;
}) => {
  if (accountDeletion.teamNames.length > 0) {
    return `You are still in ${accountDeletion.teamNames.join(", ")}. Leave each team first, or delete the ones you are the last member of.`;
  }
  return paidPlanRefusalOf(accountDeletion.personalPlans);
};
