import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** The providers this server offers, which only a deployment changes. */
export const providersQuery = queryOptions({
  queryKey: ["providers"],
  queryFn: ({ signal }) => runApi((client) => client.connection.providers(), signal),
  staleTime: Number.POSITIVE_INFINITY,
});

export const useProviders = () => useQuery(providersQuery);
