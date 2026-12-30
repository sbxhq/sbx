import { SandboxStates, fullNameOf } from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowLink, TrayRowText } from "@sbx/ui/components/tray";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useAllows } from "../account/use-allows.ts";
import { errorMessage } from "../account/auth-client.ts";
import { useConnections } from "../connections/use-connections.ts";
import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { PageHeader } from "../shared/page-header.tsx";
import { PageActions } from "../shared/page-actions.tsx";
import { PageTitle } from "../shared/page-title.tsx";
import { PageTitleBar } from "../shared/page-title-bar.tsx";
import { PageMain } from "../shared/page-main.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { sandboxCountOf } from "../shared/sandbox-count-of.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { useRovingFocus } from "../shared/use-roving-focus.ts";
import { AddRepositoryDialog } from "./add-repository-dialog.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";
import type { RepositoryTab } from "./repository-search.ts";
import { setupOf } from "./setup-of.ts";
import { useRepositories } from "./use-repositories.ts";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * What the team makes sandboxes of, each with whether it's set up. With none yet the page is the
 * GitHub picker, since adding one is the first step to a sandbox.
 */
export function RepositoriesPage(props: { adding: boolean }) {
  const slug = useSlug();
  const setsUp = useAllows("manageConnections");
  const repositories = useRepositories();
  const sandboxes = useSandboxes();
  const connections = useConnections();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(props.adding);
  const { rowLink } = useRovingFocus(repositories.data?.length ?? 0);
  const none = repositories.data?.length === 0;
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title="Repositories" />
          <PageActions>
            {!none && (
              <Button onClick={() => setAdding(true)}>
                <PlusIcon aria-hidden="true" />
                Add repository
              </Button>
            )}
          </PageActions>
        </PageTitleBar>
      </PageHeader>
      <PageMain>
        {none && (
          <Section>
            <SectionHeader title="Add your first repository">
              {setsUp.allowed && (
                <Link
                  to="/$slug/get-started"
                  params={{ slug }}
                  className="ix-link text-sm text-muted-foreground"
                >
                  Get started
                </Link>
              )}
            </SectionHeader>
            <RepositoryPicker
              connectionId={connections.data?.[0]?.id ?? null}
              returnPath={`/${slug}/repositories`}
              onAdded={(repository) =>
                navigate({
                  to: "/$slug/repositories/$repositoryId",
                  params: { slug, repositoryId: repository.id },
                })
              }
            />
          </Section>
        )}
        {!none && (
          <Tray aria-label="Repositories">
            {repositories.isPending && (
              <SkeletonRows>
                <TrayRowText title="acme/storefront" detail="Provider · main" />
              </SkeletonRows>
            )}
            {repositories.isError && (
              <RowMessage
                alert
                title="Couldn't load repositories"
                detail={errorMessage(repositories.error)}
              >
                <RetryButton onRetry={() => repositories.refetch()} />
              </RowMessage>
            )}
            {repositories.data?.map((repository, index) => {
              const providerName = connections.data?.find(
                (connection) => connection.id === repository.connectionId,
              )?.providerName;
              const own = (sandboxes.data ?? []).filter(
                (sandbox) => sandbox.repositoryId === repository.id,
              );
              const running = own.filter(
                (sandbox) => sandbox.state === SandboxStates.Running,
              ).length;
              let sandboxCount = sandboxCountOf(own.length);
              if (running > 0) sandboxCount = `${running} running`;
              const pushAccessLost = repository.pushAccessLostAt !== null;
              let search: { tab?: RepositoryTab } = {};
              if (pushAccessLost) search = { tab: "settings" };
              return (
                <TrayRow key={repository.id} variant="link">
                  <TrayRowLink
                    {...rowLink(index)}
                    render={
                      <Link
                        to="/$slug/repositories/$repositoryId"
                        params={{ slug, repositoryId: repository.id }}
                        search={search}
                      />
                    }
                  >
                    <span className="flex items-center gap-3">
                      <TrayRowText
                        title={fullNameOf(repository)}
                        detail={setupOf(repository, providerName)}
                        className="flex-1"
                      />
                      {pushAccessLost && <Badge variant="destructive">No push access</Badge>}
                      <span className="shrink-0 text-muted-foreground tabular-nums">
                        {sandboxCount}
                      </span>
                      <ChevronRightIcon
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    </span>
                  </TrayRowLink>
                </TrayRow>
              );
            })}
          </Tray>
        )}
      </PageMain>
      <AddRepositoryDialog open={adding} onOpenChange={setAdding} />
    </>
  );
}
