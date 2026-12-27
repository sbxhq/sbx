import type { RepositoryId } from "@sbx/contract";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

export const repositoryVariablesQuery = (repositoryId: RepositoryId) =>
  queryOptions({
    queryKey: ["repository-variables", repositoryId],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.repositoryVariable.repositoryVariables({ params: { repositoryId } }),
        signal,
      ),
  });

export const useRepositoryVariables = (repositoryId: RepositoryId) =>
  useQuery(repositoryVariablesQuery(repositoryId));
