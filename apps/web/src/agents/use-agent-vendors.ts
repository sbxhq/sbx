import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

export const agentVendorsQuery = queryOptions({
  queryKey: ["agent-vendors"],
  queryFn: ({ signal }) => runApi((client) => client.agent.agentVendors(), signal),
});

export const useAgentVendors = () => useQuery(agentVendorsQuery);
