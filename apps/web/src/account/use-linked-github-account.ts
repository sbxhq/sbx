import { useQuery } from "@tanstack/react-query";
import * as Effect from "effect/Effect";

import { runApi } from "../shared/api.ts";

export const LINKED_GITHUB_ACCOUNT_KEY = ["linked-github-account"];

/** The person's linked GitHub account; null when there is none, an error when GitHub refuses it. */
export const useLinkedGitHubAccount = (enabled: boolean) =>
  useQuery({
    queryKey: LINKED_GITHUB_ACCOUNT_KEY,
    queryFn: ({ signal }) =>
      runApi(
        (client) =>
          client.github
            .getLinkedGitHubAccount()
            .pipe(Effect.catchTag("GitHubNotLinked", () => Effect.succeed(null))),
        signal,
      ),
    enabled,
    retry: false,
  });
