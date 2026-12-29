import { type PlanFeature, PLAN_LIMITS } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { currentAccountQuery } from "../account/use-current-account.ts";
import { POLL_AT_REST } from "../shared/polling.ts";

/**
 * Whether the current organization's plan has the feature; undefined until that is known. A trial
 * starts moments after sign-up, so a plan without the feature is read again before it counts, and
 * every so often after that.
 */
export const usePlanIncludes = (planFeature: PlanFeature) => {
  const currentAccount = useQuery({
    ...currentAccountQuery,
    refetchOnMount: "always",
    refetchInterval: (query) => {
      const currentPlan = query.state.data?.currentOrganization.plan;
      if (currentPlan === undefined || PLAN_LIMITS[currentPlan][planFeature]) return false;
      return POLL_AT_REST;
    },
  });
  const plan = currentAccount.data?.currentOrganization.plan;
  if (plan === undefined) return undefined;
  if (PLAN_LIMITS[plan][planFeature]) return true;
  if (!currentAccount.isFetchedAfterMount) return undefined;
  return false;
};
