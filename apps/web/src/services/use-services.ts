import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

export const servicesQuery = queryOptions({
  queryKey: ["services"],
  queryFn: ({ signal }) => runApi((client) => client.service.services(), signal),
});

export const useServices = () => useQuery(servicesQuery);
