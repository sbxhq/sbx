import { queryOptions, useQuery } from "@tanstack/react-query";

import { POLL_FOR_TRIAL, POLL_WHILE_CHANGING } from "../shared/polling.ts";
import { runApi } from "../shared/run-api.ts";

export const billingQuery = queryOptions({
  queryKey: ["billing"],
  queryFn: ({ signal }) => runApi((client) => client.billing.getBilling(), signal),
});

/** How long after a checkout returns sbx keeps reading until the subscription is recorded. */
const CONFIRMING_FOR = 2 * 60 * 1000;

/**
 * Whether a read at `readAt` came after sbx stopped waiting for a checkout's subscription. A
 * checkout returns to a page that loads anew, so the wait counts from the page's load.
 */
export const stoppedConfirming = (readAt: number) =>
  readAt - performance.timeOrigin >= CONFIRMING_FOR;

/**
 * Right after a checkout (`awaitingSubscription`) it is read every two seconds until the
 * subscription is recorded, for two minutes at most. So is a trial that starts, until it has.
 */
export const useBilling = (options: { awaitingSubscription?: boolean; enabled?: boolean } = {}) =>
  useQuery({
    ...billingQuery,
    enabled: options.enabled ?? true,
    refetchInterval: (query) => {
      if (query.state.data?.trialStarting === true) return POLL_FOR_TRIAL;
      if (options.awaitingSubscription !== true) return false;
      if ((query.state.data?.subscription ?? null) !== null) return false;
      if (stoppedConfirming(query.state.dataUpdatedAt)) return false;
      return POLL_WHILE_CHANGING;
    },
  });
