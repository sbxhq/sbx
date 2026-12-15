import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** Right after a checkout it is read every two seconds until the subscription is recorded. */
export const useBilling = (awaitingSubscription = false) =>
  useQuery({
    queryKey: ["billing"],
    queryFn: ({ signal }) => runApi((client) => client.billing.getBilling(), signal),
    refetchInterval: (query) => {
      if (!awaitingSubscription || (query.state.data?.subscription ?? null) !== null) return false;
      return 2000;
    },
  });
