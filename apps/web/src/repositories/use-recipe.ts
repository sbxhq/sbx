import type { RepositoryId } from "@sbx/contract";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** The repository's saved recipe, or the starter until one is saved. */
export const recipeQuery = (repositoryId: RepositoryId) =>
  queryOptions({
    queryKey: ["repositories", repositoryId, "recipe"],
    queryFn: ({ signal }) =>
      runApi((client) => client.repository.recipe({ params: { repositoryId } }), signal),
  });

export const useRecipe = (repositoryId: RepositoryId) => useQuery(recipeQuery(repositoryId));
