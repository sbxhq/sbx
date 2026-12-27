import { queryOptions, useQuery } from "@tanstack/react-query";
import * as Effect from "effect/Effect";

import { runApi } from "../shared/run-api.ts";

/** The person's linked GitHub account; null when there is none, an error when GitHub refuses it. */
export const linkedGitHubAccountQuery = queryOptions({
  queryKey: ["linked-github-account"],
  queryFn: ({ signal }) =>
    runApi(
      (client) =>
        client.github
          .getLinkedGitHubAccount()
          .pipe(Effect.catchTag("GitHubNotLinked", () => Effect.succeed(null))),
      signal,
    ),
  retry: false,
});

export const useLinkedGitHubAccount = (enabled: boolean) =>
  useQuery({ ...linkedGitHubAccountQuery, enabled });
