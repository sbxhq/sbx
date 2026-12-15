import { isTransientSandboxState } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

export const useSandboxes = () =>
  useQuery({
    queryKey: ["sandboxes"],
    queryFn: ({ signal }) => runApi((client) => client.sandbox.list(), signal),
    refetchInterval: (query) => {
      const inProgress = query.state.data?.some((sandbox) =>
        isTransientSandboxState(sandbox.state),
      );
      if (inProgress === true) return 2000;
      return 15_000;
    },
  });
