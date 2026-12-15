import type { RepositoryId } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

export const useRepository = (repositoryId: RepositoryId) =>
  useQuery({
    queryKey: ["repositories", repositoryId],
    queryFn: ({ signal }) =>
      runApi((client) => client.repository.get({ params: { repositoryId } }), signal),
  });
