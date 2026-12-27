import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

// Without the abort signal: route loaders await this read, and a component that mounts and
// unmounts meanwhile (a pending page) would otherwise cancel it under them.
export const currentAccountQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => runApi((client) => client.account.me()),
});

export const useCurrentAccount = () => useQuery(currentAccountQuery);
