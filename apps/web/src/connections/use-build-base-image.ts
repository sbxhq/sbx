import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import type { ConnectionDetails } from "@sbx/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { connectionsQuery } from "./use-connections.ts";

/** Builds a connection's base image, for the first time or again; it shows its own failure. */
export const useBuildBaseImage = (connectionDetails: ConnectionDetails) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      runApi((client) =>
        client.connection.buildBaseImage({ params: { connectionId: connectionDetails.id } }),
      ),
    onSuccess: () =>
      captureAnalyticsEvent("base image built", { provider: connectionDetails.providerId }),
    onError: (error) => toast.error(`Couldn't start the build: ${errorMessage(error)}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectionsQuery.queryKey }),
  });
};
