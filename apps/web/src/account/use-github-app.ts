import { queryOptions, useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** sbx's GitHub App, or null while this sbx has none and GitHub is off. */
export const gitHubAppQuery = queryOptions({
  queryKey: ["github-app"],
  queryFn: ({ signal }) => runApi((client) => client.github.getGitHubApp(), signal),
  staleTime: Number.POSITIVE_INFINITY,
});

export const useGitHubApp = () => useQuery(gitHubAppQuery);
