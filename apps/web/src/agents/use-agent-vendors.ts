import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

export const useAgentVendors = () =>
  useQuery({
    queryKey: ["agent-vendors"],
    queryFn: ({ signal }) => runApi((client) => client.agent.agentVendors(), signal),
  });
