import { RepositoryId } from "@sbx/contract";
import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { apiKeysQuery } from "../../../../account/use-api-keys.ts";
import { agentAccountsQuery } from "../../../../agents/use-agent-accounts.ts";
import { agentVendorsQuery } from "../../../../agents/use-agent-vendors.ts";
import { connectionsQuery } from "../../../../connections/use-connections.ts";
import { RecipeViewer } from "../../../../onboarding/later-steps.ts";
import { isSetupFollowed } from "../../../../onboarding/setup-repository.ts";
import { prefetchMembers } from "../../../../people/use-members.ts";
import { RepositoryPage } from "../../../../repositories/repository-page.tsx";
import {
  openTabOf,
  RepositorySearch,
  type RepositoryTab,
} from "../../../../repositories/repository-search.ts";
import { recipeQuery } from "../../../../repositories/use-recipe.ts";
import { repositoriesQuery } from "../../../../repositories/use-repositories.ts";
import { repositoryQuery } from "../../../../repositories/use-repository.ts";
import { repositoryVariablesQuery } from "../../../../repositories/use-repository-variables.ts";
import { templateQuery } from "../../../../repositories/use-template.ts";
import { serviceAccountsQuery } from "../../../../services/use-service-accounts.ts";
import { servicesQuery } from "../../../../services/use-services.ts";

export const Route = createFileRoute("/_signed-in/$slug/repositories/$repositoryId")({
  params: {
    parse: (params) => ({ repositoryId: Schema.decodeSync(RepositoryId)(params.repositoryId) }),
  },
  validateSearch: RepositorySearch,
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: ({ context: { queryClient }, params: { repositoryId }, deps: { tab } }) => {
    // What the tab that opens reads, so it finds it read.
    const prefetchTab = (repositoryTab: RepositoryTab) => {
      if (repositoryTab === "recipe" || repositoryTab === "setup") {
        void queryClient.query(recipeQuery(repositoryId)).catch(noop);
      }
      if (repositoryTab === "variables" || repositoryTab === "setup") {
        void queryClient.query(repositoryVariablesQuery(repositoryId)).catch(noop);
      }
      if (repositoryTab === "recipe") {
        void queryClient.query(templateQuery(repositoryId)).catch(noop);
        void import("../../../../repositories/recipe-editor.tsx");
      }
      if (repositoryTab === "setup") {
        void queryClient.query(servicesQuery).catch(noop);
        void queryClient.query(serviceAccountsQuery).catch(noop);
        void queryClient.query(apiKeysQuery).catch(noop);
        void RecipeViewer.preload?.();
      }
    };
    void queryClient.query(connectionsQuery).catch(noop);
    // The sandboxes' rows say who started each and which agent runs in it.
    void queryClient.query(agentVendorsQuery).catch(noop);
    // Each connected agent's session type for this repository, under its sandboxes.
    void queryClient.query(agentAccountsQuery).catch(noop);
    void prefetchMembers(queryClient);
    // Without a tab, or on Set up, the tab that opens depends on whether the recipe is saved: known
    // from the list when it was read, else from the repository once it is.
    const known =
      queryClient.getQueryData(repositoryQuery(repositoryId).queryKey) ??
      queryClient
        .getQueryData(repositoriesQuery.queryKey)
        ?.find((repository) => repository.id === repositoryId);
    if (known !== undefined || (tab !== undefined && tab !== "setup")) {
      void queryClient.query(repositoryQuery(repositoryId)).catch(noop);
      prefetchTab(openTabOf(tab, known, isSetupFollowed(repositoryId)));
      return;
    }
    void queryClient
      .query({ ...repositoryQuery(repositoryId), staleTime: "static" })
      .then((repositoryDetails) =>
        prefetchTab(openTabOf(tab, repositoryDetails, isSetupFollowed(repositoryId))),
      )
      .catch(() => undefined);
  },
  component: RepositoryRoute,
});

function RepositoryRoute() {
  const { repositoryId } = Route.useParams();
  const { tab } = Route.useSearch();
  return <RepositoryPage key={repositoryId} repositoryId={repositoryId} tab={tab} />;
}
