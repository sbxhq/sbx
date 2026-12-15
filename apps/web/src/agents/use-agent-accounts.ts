import { KeyStatuses } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** Polled every five seconds while a controller hasn't reported yet. */
export const useAgentAccounts = () =>
  useQuery({
    queryKey: ["agent-accounts"],
    queryFn: ({ signal }) => runApi((client) => client.agent.agentAccounts(), signal),
    refetchInterval: (query) => {
      const anyWaiting = query.state.data?.some(
        (agentAccount) => agentAccount.keyStatus === KeyStatuses.Unchecked,
      );
      if (anyWaiting === true) return 5000;
      return false;
    },
  });
