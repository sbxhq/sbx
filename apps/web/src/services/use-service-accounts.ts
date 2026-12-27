import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** The organization's service accounts; every ten seconds while one is unavailable. */
export const serviceAccountsQuery = queryOptions({
  queryKey: ["service-accounts"],
  queryFn: ({ signal }) => runApi((client) => client.service.accounts(), signal),
  refetchInterval: (query) => {
    const anyUnavailable = query.state.data?.some(
      (serviceAccount) => serviceAccount.unavailableUntil !== null,
    );
    if (anyUnavailable === true) return 10_000;
    return false;
  },
});

export const useServiceAccounts = () => useQuery(serviceAccountsQuery);
