import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { currentAccountQuery } from "../../../account/use-current-account.ts";
import { gitHubAppQuery } from "../../../account/use-github-app.ts";
import { linkedGitHubAccountQuery } from "../../../account/use-linked-github-account.ts";
import { agentAccountsQuery } from "../../../agents/use-agent-accounts.ts";
import { agentVendorsQuery } from "../../../agents/use-agent-vendors.ts";
import { connectionsQuery } from "../../../connections/use-connections.ts";
import { providersQuery } from "../../../connections/use-providers.ts";
import { GetStartedPage } from "../../../onboarding/get-started-page.tsx";
import { preloadLaterSteps } from "../../../onboarding/later-steps.ts";
import { repositoriesQuery } from "../../../repositories/use-repositories.ts";

export const Route = createFileRoute("/_signed-in/$slug/get-started")({
  // What decides the step it opens on, and the first step's providers, are awaited, so the page
  // never opens on placeholders; the page before it stays until then. A read that fails leaves the
  // page to try again. The later steps' data loads meanwhile.
  loader: async ({ context: { queryClient } }) => {
    void queryClient.query(linkedGitHubAccountQuery).catch(noop);
    void queryClient.query(agentVendorsQuery).catch(noop);
    void queryClient.query(agentAccountsQuery).catch(noop);
    await Promise.allSettled([
      queryClient.query({ ...providersQuery, staleTime: "static" }),
      queryClient.query({ ...connectionsQuery, staleTime: "static" }),
      queryClient.query({ ...repositoriesQuery, staleTime: "static" }),
      queryClient.query({ ...gitHubAppQuery, staleTime: "static" }),
      queryClient.query({ ...currentAccountQuery, staleTime: "static" }),
    ]);
    // The later steps' code, once nothing the first one needs is still downloading.
    preloadLaterSteps();
  },
  component: GetStartedPage,
});
