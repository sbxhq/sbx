import type { RepositoryId } from "@sbx/contract";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";
import { repositoriesQuery } from "./use-repositories.ts";

export const repositoryQuery = (repositoryId: RepositoryId) =>
  queryOptions({
    queryKey: ["repositories", repositoryId],
    queryFn: ({ signal }) =>
      runApi((client) => client.repository.get({ params: { repositoryId } }), signal),
    // Until the recipe is saved, the person's agent is setting it up: its page follows along.
    refetchInterval: (query) => {
      if (query.state.data?.recipeSavedAt === null) return 5000;
      return false;
    },
  });

/** Opened from the list, it shows the list's row while reading its own. */
export const useRepository = (repositoryId: RepositoryId) => {
  const queryClient = useQueryClient();
  return useQuery({
    ...repositoryQuery(repositoryId),
    placeholderData: () =>
      queryClient
        .getQueryData(repositoriesQuery.queryKey)
        ?.find((repository) => repository.id === repositoryId),
  });
};
