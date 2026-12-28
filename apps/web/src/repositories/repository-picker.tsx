import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type ConnectionId,
  type GitHubRepositoryMatch,
  type RepositoryDetails,
  RepositoryLimitReached,
  fullNameOf,
} from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@sbx/ui/components/input-group";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tray, TrayRow, TrayRowDetail, TrayRowText, TrayRowTitle } from "@sbx/ui/components/tray";
import { keepPreviousData, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { LockIcon, SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useGitHubApp } from "../account/use-github-app.ts";
import { useLinkGitHub } from "../account/use-link-github.ts";
import { useLinkedGitHubAccount } from "../account/use-linked-github-account.ts";
import { type LimitReached, LimitDialog } from "../billing/limit-dialog.tsx";
import { billingQuery } from "../billing/use-billing.ts";
import { runApi } from "../shared/run-api.ts";
import { relativeTime } from "../shared/relative-time.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { agentAccountsQuery } from "../agents/use-agent-accounts.ts";
import { agentVendorsQuery } from "../agents/use-agent-vendors.ts";
import { githubInstallUrl } from "./github-install-url.ts";
import { repositoriesQuery, useRepositories } from "./use-repositories.ts";
import { useSlug } from "../organizations/use-slug.ts";

/** The text once typing has stopped for a moment, so each key doesn't ask GitHub. */
const useSettled = (value: string) => {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 250);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
};

const blockedOf = (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
  if (!gitHubRepositoryMatch.private) return null;
  if (gitHubRepositoryMatch.installationId === null) return "sbx's GitHub App can't reach it";
  if (!gitHubRepositoryMatch.canPush) return "You can't push to it";
  return null;
};

/** The repositories on GitHub that match `query`, newest push first. */
export const githubRepositoriesQuery = (query: string) =>
  queryOptions({
    queryKey: ["github-repositories", query],
    queryFn: ({ signal }) =>
      runApi((client) => client.github.searchGitHubRepositories({ query: { query } }), signal),
  });

/**
 * A searchable list of the repositories you reach on GitHub, newest push first, each with Add,
 * which stays busy until the repository's page opens.
 */
export function RepositoryPicker(props: {
  connectionId: ConnectionId | null;
  returnPath: string;
  onAdded: (repository: RepositoryDetails) => Promise<unknown>;
}) {
  const slug = useSlug();
  const queryClient = useQueryClient();
  const repositories = useRepositories();
  const linked = useLinkedGitHubAccount(true);
  const githubApp = useGitHubApp();
  const linkGitHub = useLinkGitHub(props.returnPath);
  const [query, setQuery] = useState("");
  const settled = useSettled(query.trim());
  const [limitReached, setLimitReached] = useState<LimitReached | null>(null);
  const matches = useQuery({
    ...githubRepositoriesQuery(settled),
    placeholderData: keepPreviousData,
  });
  const add = async (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
    try {
      const repository = await runApi((client) =>
        client.repository.add({
          payload: {
            owner: gitHubRepositoryMatch.owner,
            name: gitHubRepositoryMatch.name,
            connectionId: props.connectionId,
          },
        }),
      );
      captureAnalyticsEvent("repository added", { private: repository.private ?? "unknown" });
      await queryClient.invalidateQueries({ queryKey: repositoriesQuery.queryKey, exact: true });
      await queryClient.invalidateQueries({ queryKey: billingQuery.queryKey });
      // Each coding agent's session types come from the repositories.
      await queryClient.invalidateQueries({ queryKey: agentVendorsQuery.queryKey });
      await queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey });
      await props.onAdded(repository);
    } catch (error) {
      if (error instanceof RepositoryLimitReached) {
        setLimitReached({ kind: "repositories", plan: error.plan, limit: error.limit });
        return;
      }
      throw error;
    }
  };
  const searching = query.trim() !== settled || (matches.isFetching && !matches.isPending);
  const notLinked = linked.isSuccess && linked.data === null;
  let emptyTitle = "No repositories here";
  if (settled !== "") emptyTitle = `Nothing matches “${settled}”`;
  return (
    <div className="grid gap-3">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label="Search repositories on GitHub"
          placeholder="Search, or paste owner/name"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <span
            className="flex transition-opacity data-[idle=true]:opacity-0"
            data-idle={!searching}
            aria-hidden={!searching}
          >
            <Spinner aria-label="Searching" />
          </span>
        </InputGroupAddon>
      </InputGroup>
      <Tray aria-label="Repositories on GitHub" aria-busy={matches.isFetching}>
        {notLinked && (
          <RowMessage
            title="Link GitHub for your private repositories"
            detail="Or paste owner/name for a public one."
          >
            <BusyButton
              variant="outline"
              onAction={() => linkGitHub.mutateAsync().then(() => undefined)}
            >
              Link GitHub
            </BusyButton>
          </RowMessage>
        )}
        {matches.isPending && (
          <SkeletonRows count={3}>
            <TrayRowText title="acme/storefront" detail="Pushed 2 h ago" />
          </SkeletonRows>
        )}
        {matches.isError && (
          <RowMessage alert title="Couldn't reach GitHub" detail={errorMessage(matches.error)}>
            <RetryButton onRetry={() => matches.refetch()} />
          </RowMessage>
        )}
        {matches.data?.length === 0 && !(notLinked && settled === "") && (
          <RowMessage title={emptyTitle}>
            {githubApp.data !== null && githubApp.data !== undefined && (
              <Button
                variant="outline"
                nativeButton={false}
                render={
                  <a
                    href={githubInstallUrl(githubApp.data.slug, props.returnPath)}
                    target="_blank"
                    rel="noreferrer"
                  />
                }
              >
                Change access
              </Button>
            )}
          </RowMessage>
        )}
        {matches.data?.map((match) => {
          const fullName = fullNameOf(match);
          const added = repositories.data?.find(
            (repository) => repository.owner === match.owner && repository.name === match.name,
          );
          const blocked = blockedOf(match);
          let detail = blocked ?? "Never pushed";
          if (blocked === null && match.pushedAt !== null) {
            detail = `Pushed ${relativeTime(match.pushedAt, matches.dataUpdatedAt)}`;
          }
          return (
            <TrayRow key={match.githubId}>
              <TrayRowText className="flex-1">
                <TrayRowTitle>
                  <span className="flex items-center gap-1.5">
                    <span className="truncate">{fullName}</span>
                    {match.private && (
                      <LockIcon
                        aria-label="Private"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
                  </span>
                </TrayRowTitle>
                <TrayRowDetail>{detail}</TrayRowDetail>
              </TrayRowText>
              {added !== undefined && (
                <Button
                  variant="ghost"
                  nativeButton={false}
                  render={
                    <Link
                      to="/$slug/repositories/$repositoryId"
                      params={{ slug, repositoryId: added.id }}
                    />
                  }
                >
                  Open
                </Button>
              )}
              {added === undefined && blocked === null && (
                <BusyButton
                  variant="outline"
                  aria-label={`Add ${fullName}`}
                  onAction={() => add(match)}
                  onError={(error) =>
                    toast.error(`Couldn't add ${fullName}: ${errorMessage(error)}`)
                  }
                >
                  Add
                </BusyButton>
              )}
            </TrayRow>
          );
        })}
      </Tray>
      <LimitDialog
        limitReached={limitReached}
        onOpenChange={(open) => {
          if (!open) setLimitReached(null);
        }}
      />
    </div>
  );
}
