import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** The organization's repositories, oldest first. */
export const repositoriesQuery = queryOptions({
  queryKey: ["repositories"],
  queryFn: ({ signal }) => runApi((client) => client.repository.list(), signal),
});

export const useRepositories = () => useQuery(repositoriesQuery);
