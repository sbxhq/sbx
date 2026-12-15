import { type SandboxId, ServiceResourceStatuses } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** A sandbox's service resources; every five seconds while one is being made or deleted. */
export const useSandboxResources = (sandboxId: SandboxId) =>
  useQuery({
    queryKey: ["sandboxes", sandboxId, "resources"],
    queryFn: ({ signal }) =>
      runApi((client) => client.serviceResource.list({ params: { sandboxId } }), signal),
    refetchInterval: (query) => {
      const anyChanging = query.state.data?.some(
        (serviceResource) =>
          serviceResource.status === ServiceResourceStatuses.Creating ||
          serviceResource.status === ServiceResourceStatuses.Deleting,
      );
      if (anyChanging === true) return 5000;
      return false;
    },
  });
