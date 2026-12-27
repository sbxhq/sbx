import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** The providers this server offers. */
export const providersQuery = queryOptions({
  queryKey: ["providers"],
  queryFn: ({ signal }) => runApi((client) => client.connection.providers(), signal),
});

export const useProviders = () => useQuery(providersQuery);
