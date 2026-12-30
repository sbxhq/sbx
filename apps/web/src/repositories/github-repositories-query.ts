import { queryOptions } from "@tanstack/react-query";

import { runApi } from "../shared/run-api.ts";

/** The repositories on GitHub that match `query`, newest push first. */
export const githubRepositoriesQuery = (query: string) =>
  queryOptions({
    queryKey: ["github-repositories", query],
    queryFn: ({ signal }) =>
      runApi((client) => client.github.searchGitHubRepositories({ query: { query } }), signal),
  });
