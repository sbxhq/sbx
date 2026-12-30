import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type ConnectionId,
  type GitHubRepositoryMatch,
  type RepositoryDetails,
  RepositoryLimitReached,
  fullNameOf,
} from "@sbx/contract";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePanel,
} from "@sbx/ui/components/autocomplete";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { InputGroupAddon } from "@sbx/ui/components/input-group";
import { Skeleton } from "@sbx/ui/components/skeleton";
import { Spinner } from "@sbx/ui/components/spinner";
import { Text } from "@sbx/ui/components/text";
import { Tray } from "@sbx/ui/components/tray";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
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
import { agentAccountsQuery } from "../agents/use-agent-accounts.ts";
import { agentVendorsQuery } from "../agents/use-agent-vendors.ts";
import { githubInstallUrl } from "./github-install-url.ts";
import { githubRepositoriesQuery } from "./github-repositories-query.ts";
import { repositoriesQuery, useRepositories } from "./use-repositories.ts";
import { useSlug } from "../organizations/use-slug.ts";

const SKELETON_ROWS = 8;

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
  if (gitHubRepositoryMatch.installationId === null) return "No GitHub access";
  if (!gitHubRepositoryMatch.canPush) return "No push access";
  return null;
};

/**
 * A searchable list of the repositories you reach on GitHub, newest push first. Choosing one adds
 * it, and its row stays busy until the repository's page opens.
 */
export function RepositoryPicker(props: {
  connectionId: ConnectionId | null;
  returnPath: string;
  onAdded: (repository: RepositoryDetails) => Promise<unknown>;
}) {
  const slug = useSlug();
  const navigate = useNavigate();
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
  const [addingId, setAddingId] = useState<number | null>(null);
  const stale = query.trim() !== settled || matches.isPlaceholderData;
  const addedAs = (gitHubRepositoryMatch: GitHubRepositoryMatch) =>
    repositories.data?.find(
      (repository) =>
        repository.owner === gitHubRepositoryMatch.owner &&
        repository.name === gitHubRepositoryMatch.name,
    );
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
  /** Adds the one chosen, or opens it when the team already has it. */
  const choose = async (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
    // Until the answer for what is typed arrives, the list still shows the one before.
    if (addingId !== null || stale) return;
    const added = addedAs(gitHubRepositoryMatch);
    if (added !== undefined) {
      await navigate({
        to: "/$slug/repositories/$repositoryId",
        params: { slug, repositoryId: added.id },
      });
      return;
    }
    setAddingId(gitHubRepositoryMatch.githubId);
    await add(gitHubRepositoryMatch).catch((error: Error) => {
      toast.error(`Couldn't add ${fullNameOf(gitHubRepositoryMatch)}: ${errorMessage(error)}`);
    });
    setAddingId(null);
  };
  const searching = stale || (matches.isFetching && !matches.isPending);
  const notLinked = linked.isSuccess && linked.data === null;
  let emptyTitle = "No repositories here";
  if (settled !== "") emptyTitle = `Nothing matches “${settled}”`;
  const showsList = !matches.isError && !(notLinked && settled === "");
  return (
    <div className="grid gap-3">
      <Autocomplete
        inline
        open
        mode="none"
        autoHighlight
        items={matches.data ?? []}
        itemToStringValue={fullNameOf}
        value={query}
        onValueChange={(value, details) => {
          // Choosing one would put its name in the search.
          if (details.reason !== "item-press") setQuery(value);
        }}
      >
        <AutocompleteInput
          type="search"
          aria-label="Search repositories on GitHub"
          placeholder="Search, or paste owner/name"
        >
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupAddon align="inline-end">
            <span
              className="flex transition-opacity data-[idle=true]:opacity-0"
              data-idle={!searching}
              aria-hidden={!searching}
            >
              <Spinner aria-label="Searching" />
            </span>
          </InputGroupAddon>
        </AutocompleteInput>
        {notLinked && (
          <Tray>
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
          </Tray>
        )}
        {matches.isError && (
          <Tray>
            <RowMessage alert title="Couldn't reach GitHub" detail={errorMessage(matches.error)}>
              <RetryButton onRetry={() => matches.refetch()} />
            </RowMessage>
          </Tray>
        )}
        {showsList && (
          <AutocompletePanel aria-busy={matches.isFetching}>
            {matches.isPending && (
              <div className="grid gap-1 p-1">
                <span className="sr-only">Loading</span>
                {Array.from({ length: SKELETON_ROWS }, (_, position) => (
                  <Skeleton key={position} className="h-9" />
                ))}
              </div>
            )}
            {matches.data?.length === 0 && (
              <div className="grid h-full place-items-center p-4">
                <Text>{emptyTitle}</Text>
              </div>
            )}
            <AutocompleteList variant="panel" aria-label="Repositories on GitHub">
              {(gitHubRepositoryMatch: GitHubRepositoryMatch) => (
                <AutocompleteItem
                  key={gitHubRepositoryMatch.githubId}
                  size="lg"
                  value={gitHubRepositoryMatch}
                  disabled={blockedOf(gitHubRepositoryMatch) !== null}
                  onClick={() => void choose(gitHubRepositoryMatch)}
                >
                  <MatchRow
                    match={gitHubRepositoryMatch}
                    added={addedAs(gitHubRepositoryMatch) !== undefined}
                    adding={addingId === gitHubRepositoryMatch.githubId}
                    now={matches.dataUpdatedAt}
                  />
                </AutocompleteItem>
              )}
            </AutocompleteList>
          </AutocompletePanel>
        )}
      </Autocomplete>
      {githubApp.data !== null && githubApp.data !== undefined && !notLinked && (
        <Text className="justify-self-start">
          <a
            href={githubInstallUrl(githubApp.data.slug, props.returnPath)}
            target="_blank"
            rel="noreferrer"
            className="ix-link"
          >
            Change GitHub access
          </a>
        </Text>
      )}
      <LimitDialog
        limitReached={limitReached}
        onOpenChange={(open) => {
          if (!open) setLimitReached(null);
        }}
      />
    </div>
  );
}

/** One repository on one line: its name, then its last push, or what choosing it does while it is highlighted. */
function MatchRow(props: {
  match: GitHubRepositoryMatch;
  added: boolean;
  adding: boolean;
  now: number;
}) {
  const { match } = props;
  let detail = blockedOf(match) ?? "";
  if (detail === "" && match.pushedAt !== null) detail = relativeTime(match.pushedAt, props.now);
  if (props.added) detail = "Added";
  let action = "Add";
  if (props.added) action = "Open";
  return (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate">
          <Text variant="aside">{match.owner}/</Text>
          <Text variant="title">{match.name}</Text>
        </span>
        {match.private && (
          <LockIcon aria-label="Private" className="size-3.5 text-muted-foreground" />
        )}
      </span>
      {props.adding && <Spinner aria-label="Adding" />}
      {!props.adding && (
        <>
          <Text className="shrink-0 group-data-highlighted/autocomplete-item:hidden">{detail}</Text>
          <Text
            variant="title"
            className="hidden shrink-0 group-data-highlighted/autocomplete-item:inline"
          >
            {action}
          </Text>
        </>
      )}
    </>
  );
}
