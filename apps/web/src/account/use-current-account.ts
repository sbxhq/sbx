import { queryOptions, useQuery } from "@tanstack/react-query";

import { POLL_FOR_TRIAL } from "../shared/polling.ts";
import { runApi } from "../shared/run-api.ts";

// Without the abort signal: route loaders await this read, and a component that mounts and
// unmounts meanwhile (a pending page) would otherwise cancel it under them.
export const currentAccountQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => runApi((client) => client.account.me()),
});

/** Read again while the organization's trial starts, so its plan shows without a reload. */
export const useCurrentAccount = () =>
  useQuery({
    ...currentAccountQuery,
    refetchInterval: (query) => {
      if (query.state.data?.currentOrganization.trialStarting === true) return POLL_FOR_TRIAL;
      return false;
    },
  });
