import type { SandboxDetails } from "@sbx/contract";
import type { QueryClient } from "@tanstack/react-query";

import { sandboxQuery } from "./use-sandbox.ts";
import { sandboxesQuery } from "./use-sandboxes.ts";

/** Shows a sandbox sbx answered with on its page and in the list at once, before either reads again. */
export const showSandbox = (queryClient: QueryClient, sandboxDetails: SandboxDetails) => {
  queryClient.setQueryData(sandboxQuery(sandboxDetails.id).queryKey, sandboxDetails);
  queryClient.setQueryData(sandboxesQuery.queryKey, (sandboxes) => {
    if (sandboxes === undefined) return sandboxes;
    if (!sandboxes.some((sandbox) => sandbox.id === sandboxDetails.id)) {
      return [...sandboxes, sandboxDetails];
    }
    return sandboxes.map((sandbox) => {
      if (sandbox.id === sandboxDetails.id) return sandboxDetails;
      return sandbox;
    });
  });
};
