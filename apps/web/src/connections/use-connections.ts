import { ImageStatuses } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/**
 * The organization's connections, oldest first: a new sandbox defaults to the first. Refreshes every
 * five seconds while a base image builds, and every ten while one is unavailable, so either shows
 * when it is over.
 */
export const useConnections = () =>
  useQuery({
    queryKey: ["connections"],
    queryFn: ({ signal }) => runApi((client) => client.connection.list(), signal),
    refetchInterval: (query) => {
      const anyBuilding = query.state.data?.some(
        (organizationConnection) =>
          organizationConnection.baseImageStatus === ImageStatuses.Building,
      );
      if (anyBuilding === true) return 5000;
      const anyUnavailable = query.state.data?.some(
        (organizationConnection) => organizationConnection.unavailableUntil !== null,
      );
      if (anyUnavailable === true) return 10_000;
      return false;
    },
  });
