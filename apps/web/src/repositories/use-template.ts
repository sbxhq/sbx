import { type RepositoryId, ImageStatuses } from "@sbx/contract";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

export const templateQuery = (repositoryId: RepositoryId) =>
  queryOptions({
    queryKey: ["repositories", repositoryId, "template"],
    queryFn: ({ signal }) =>
      runApi((client) => client.repository.template({ params: { repositoryId } }), signal),
    refetchInterval: (query) => {
      if (query.state.data?.status === ImageStatuses.Building) return 5000;
      return false;
    },
  });

export const useTemplate = (repositoryId: RepositoryId) => useQuery(templateQuery(repositoryId));
