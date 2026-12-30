import { isTransientSandboxState, SandboxStatuses } from "@sbx/contract";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";
import { keepUnchanged } from "../shared/keep-unchanged.ts";
import { POLL_AT_REST, POLL_WHILE_CHANGING } from "../shared/polling.ts";

export const sandboxesQuery = queryOptions({
  queryKey: ["sandboxes"],
  queryFn: ({ signal }) => runApi((client) => client.sandbox.list(), signal),
  structuralSharing: keepUnchanged,
  refetchInterval: (query) => {
    const changing = query.state.data?.some(
      (sandbox) =>
        isTransientSandboxState(sandbox.state) || sandbox.status === SandboxStatuses.Starting,
    );
    if (changing === true) return POLL_WHILE_CHANGING;
    return POLL_AT_REST;
  },
});

export const useSandboxes = () => useQuery(sandboxesQuery);
