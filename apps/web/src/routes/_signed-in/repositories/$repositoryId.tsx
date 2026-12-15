import { RepositoryId } from "@sbx/contract";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sbx/ui/components/tabs";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { GitHubAccessAlert } from "../../../repositories/github-access-alert.tsx";
import { PreviewsCard } from "../../../repositories/previews-card.tsx";
import { PullRequestsCard } from "../../../repositories/pull-requests-card.tsx";
import { RecipeCard } from "../../../repositories/recipe-card.tsx";
import { RepositoryHeader } from "../../../repositories/repository-header.tsx";
import {
  RepositorySearch,
  RepositoryTab,
  RepositoryTabs,
} from "../../../repositories/repository-search.ts";
import { TemplateCard } from "../../../repositories/template-card.tsx";
import { VariablesCard } from "../../../repositories/variables-card.tsx";

export const Route = createFileRoute("/_signed-in/repositories/$repositoryId")({
  params: {
    parse: (params) => ({ repositoryId: Schema.decodeSync(RepositoryId)(params.repositoryId) }),
  },
  validateSearch: RepositorySearch,
  component: RepositoryPage,
});

function RepositoryPage() {
  const { repositoryId } = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <main className="flex flex-col gap-4">
      <RepositoryHeader repositoryId={repositoryId} />
      <GitHubAccessAlert repositoryId={repositoryId} />
      <Tabs
        value={tab ?? RepositoryTabs.Recipe}
        onValueChange={(openedTab) => {
          if (!Schema.is(RepositoryTab)(openedTab)) return;
          void navigate({ search: (previous) => ({ ...previous, tab: openedTab }) });
        }}
      >
        <TabsList variant="line">
          <TabsTrigger value={RepositoryTabs.Recipe}>Recipe</TabsTrigger>
          <TabsTrigger value={RepositoryTabs.EnvironmentVariables}>
            Environment Variables
          </TabsTrigger>
          <TabsTrigger value={RepositoryTabs.Previews}>Previews</TabsTrigger>
          <TabsTrigger value={RepositoryTabs.PullRequests}>Pull requests</TabsTrigger>
        </TabsList>
        <TabsContent value={RepositoryTabs.Recipe}>
          <div className="flex flex-col gap-4">
            <RecipeCard repositoryId={repositoryId} />
            <TemplateCard repositoryId={repositoryId} />
          </div>
        </TabsContent>
        <TabsContent value={RepositoryTabs.EnvironmentVariables}>
          <VariablesCard repositoryId={repositoryId} />
        </TabsContent>
        <TabsContent value={RepositoryTabs.Previews}>
          <PreviewsCard repositoryId={repositoryId} />
        </TabsContent>
        <TabsContent value={RepositoryTabs.PullRequests}>
          <PullRequestsCard repositoryId={repositoryId} />
        </TabsContent>
      </Tabs>
    </main>
  );
}
