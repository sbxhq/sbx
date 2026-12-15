import type { RepositoryId } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** The repository's saved recipe, or the starter until one is saved. */
export const useRecipe = (repositoryId: RepositoryId) =>
  useQuery({
    queryKey: ["repositories", repositoryId, "recipe"],
    queryFn: ({ signal }) =>
      runApi((client) => client.repository.recipe({ params: { repositoryId } }), signal),
  });
