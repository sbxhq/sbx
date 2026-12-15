import { useQuery } from "@tanstack/react-query";

import { runApi } from "../shared/api.ts";

/** sbx's GitHub App, or null while this sbx has none and GitHub is off. */
export const useGitHubApp = () =>
  useQuery({
    queryKey: ["github-app"],
    queryFn: ({ signal }) => runApi((client) => client.github.getGitHubApp(), signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
