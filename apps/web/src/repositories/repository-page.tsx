import { type RepositoryId, RepositoryNotFound, fullNameOf } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Tray } from "@sbx/ui/components/tray";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import type * as React from "react";
import { lazy, Suspense, useState } from "react";

import { RepositorySessionTypes } from "../agents/repository-session-types.tsx";
import { useConnections } from "../connections/use-connections.ts";
import { NewSandboxDialog } from "../sandboxes/new-sandbox-dialog.tsx";
import { SandboxRows } from "../sandboxes/sandbox-rows.tsx";
import { SandboxSkeletonRows } from "../sandboxes/sandbox-skeleton-rows.tsx";
import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { PageHeader } from "../shared/page-header.tsx";
import { PageActions } from "../shared/page-actions.tsx";
import { PageTitle } from "../shared/page-title.tsx";
import { PageTitleBar } from "../shared/page-title-bar.tsx";
import { PageMain } from "../shared/page-main.tsx";
import { PageTabs } from "../shared/page-tabs.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { RecipeEditorSkeleton } from "./recipe-editor-skeleton.tsx";
import { RepositorySettings } from "./repository-settings.tsx";
import { RepositorySetup } from "./repository-setup.tsx";
import { openTabOf, type RepositoryTab } from "./repository-search.ts";
import { setupOf } from "./setup-of.ts";
import { TemplateSection } from "./template-section.tsx";
import { useRepository } from "./use-repository.ts";
import { VariablesEditor } from "./variables-editor.tsx";
import { useSlug } from "../organizations/use-slug.ts";

// The editor brings CodeMirror and the recipe's checker, most of this page's code: it loads when
// its tab is about to open, not with the page.
const RecipeEditor = lazy(() =>
  import("./recipe-editor.tsx").then((module) => ({ default: module.RecipeEditor })),
);

const TABS: ReadonlyArray<{ value: RepositoryTab; label: string }> = [
  { value: "sandboxes", label: "Sandboxes" },
  { value: "recipe", label: "Recipe" },
  { value: "variables", label: "Environment variables" },
  { value: "settings", label: "Settings" },
];

/**
 * A repository: its sandboxes first, then how they're made. Until its
 * recipe is saved it opens on Set up.
 */
export function RepositoryPage(props: {
  repositoryId: RepositoryId;
  tab: RepositoryTab | undefined;
}) {
  const slug = useSlug();
  const navigate = useNavigate();
  const repository = useRepository(props.repositoryId);
  const sandboxes = useSandboxes();
  const connections = useConnections();
  const [creating, setCreating] = useState(false);
  const fullName = repository.data && fullNameOf(repository.data);
  const providerName = connections.data?.find(
    (connection) => connection.id === repository.data?.connectionId,
  )?.providerName;
  const settingUp = repository.data?.recipeSavedAt === null;
  const tab = openTabOf(props.tab, repository.data);
  let tabs = TABS;
  if (settingUp) tabs = [{ value: "setup", label: "Set up" }, ...TABS];
  const openTab = (repositoryTab: RepositoryTab) =>
    void navigate({
      to: "/$slug/repositories/$repositoryId",
      params: { slug, repositoryId: props.repositoryId },
      search: { tab: repositoryTab },
    });
  const own = sandboxes.data?.filter((sandbox) => sandbox.repositoryId === props.repositoryId);
  let actions: React.ReactNode;
  if (repository.data !== undefined && !settingUp) {
    actions = (
      <Button onClick={() => setCreating(true)}>
        <PlusIcon aria-hidden="true" />
        New sandbox
      </Button>
    );
  }
  let meta: React.ReactNode = <span className="sbx-skeleton">Provider · main</span>;
  if (repository.data !== undefined) {
    meta = <span className="truncate">{setupOf(repository.data, providerName)}</span>;
  }
  let title = fullName;
  if (repository.isError) {
    title = "Repository";
    meta = undefined;
  }
  let pageTabs: React.ReactNode;
  if (repository.isPending || repository.data !== undefined) {
    pageTabs = (
      <PageTabs
        label="Repository"
        pending={repository.isPending}
        tabs={tabs.map((each) => ({
          label: each.label,
          current: each.value === tab,
          link: {
            to: "/$slug/repositories/$repositoryId",
            params: { slug, repositoryId: props.repositoryId },
            search: { tab: each.value },
          },
        }))}
      />
    );
  }
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title={title}>{meta}</PageTitle>
          <PageActions>{actions}</PageActions>
        </PageTitleBar>
        {pageTabs}
      </PageHeader>
      <PageMain>
        {repository.error instanceof RepositoryNotFound && (
          <Tray>
            <RowMessage title="This repository is gone">
              <Button
                variant="outline"
                nativeButton={false}
                render={<Link to="/$slug/repositories" params={{ slug }} />}
              >
                All repositories
              </Button>
            </RowMessage>
          </Tray>
        )}
        {repository.isError && !(repository.error instanceof RepositoryNotFound) && (
          <Tray>
            <RowMessage alert title="Couldn't load this repository" detail="sbx isn't responding.">
              <RetryButton onRetry={() => repository.refetch()} />
            </RowMessage>
          </Tray>
        )}
        {repository.isPending && (
          <Tray aria-label="Sandboxes">
            <SandboxSkeletonRows />
          </Tray>
        )}
        {repository.data !== undefined && (
          <>
            {tab === "setup" && <RepositorySetup repository={repository.data} />}
            {tab === "sandboxes" && (
              <div className="grid gap-8">
                <SandboxRows label="Sandboxes" sandboxes={own ?? []}>
                  {own === undefined && <SandboxSkeletonRows />}
                  {own?.length === 0 && settingUp && (
                    <RowMessage title="No sandboxes yet" detail="Set the repository up first.">
                      <Button variant="outline" onClick={() => openTab("setup")}>
                        Set it up
                      </Button>
                    </RowMessage>
                  )}
                  {own?.length === 0 && !settingUp && <RowMessage title="No sandboxes yet" />}
                </SandboxRows>
                <RepositorySessionTypes repositoryId={props.repositoryId} />
              </div>
            )}
            {tab === "recipe" && (
              <div className="grid gap-8">
                <Suspense fallback={<RecipeEditorSkeleton />}>
                  <RecipeEditor repositoryId={props.repositoryId} />
                </Suspense>
                <TemplateSection repositoryId={props.repositoryId} />
              </div>
            )}
            {tab === "variables" && <VariablesEditor repositoryId={props.repositoryId} />}
            {tab === "settings" && (
              <Section>
                <SectionHeader title="Settings" hideTitle />
                <RepositorySettings repository={repository.data} />
              </Section>
            )}
            <NewSandboxDialog
              open={creating}
              onOpenChange={setCreating}
              repositories={[repository.data]}
              repositoryId={props.repositoryId}
            />
          </>
        )}
      </PageMain>
    </>
  );
}
