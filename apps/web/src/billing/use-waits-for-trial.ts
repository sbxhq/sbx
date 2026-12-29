import { useCurrentAccount } from "../account/use-current-account.ts";
import { useBilling } from "./use-billing.ts";

/** How long after a page loads it waits for a trial, which starts within seconds unless billing is down. */
const WAITING_FOR = 10_000;

/**
 * Whether a new person still waits for their trial, so they arrive with their plan settled. Both
 * reads are waited for, since each page shows one or the other. After ten seconds they get in
 * anyway, on Free, and the trial shows as soon as it is recorded.
 */
export const useWaitsForTrial = () => {
  const currentAccount = useCurrentAccount();
  const billing = useBilling();
  if (currentAccount.data === undefined) return false;
  const starting =
    currentAccount.data.currentOrganization.trialStarting || billing.data?.trialStarting === true;
  const readAt = Math.max(currentAccount.dataUpdatedAt, currentAccount.errorUpdatedAt);
  return starting && readAt - performance.timeOrigin < WAITING_FOR;
};
