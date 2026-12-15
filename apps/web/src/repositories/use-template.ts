import { type RepositoryId, ImageStatuses } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

export const useTemplate = (repositoryId: RepositoryId) =>
  useQuery({
    queryKey: ["repositories", repositoryId, "template"],
    queryFn: ({ signal }) =>
      runApi((client) => client.repository.template({ params: { repositoryId } }), signal),
    refetchInterval: (query) => {
      if (query.state.data?.status === ImageStatuses.Building) return 5000;
      return false;
    },
  });
