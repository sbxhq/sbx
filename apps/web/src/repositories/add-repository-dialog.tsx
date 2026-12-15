import {
  GitHubLinkBroken,
  type GitHubRepositoryMatch,
  type RepositoryDetails,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@sbx/ui/components/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@sbx/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@sbx/ui/components/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { Spinner } from "@sbx/ui/components/spinner";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { FolderGit2Icon, LockIcon, PlusIcon, SearchIcon, SearchXIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { githubSignInErrorMessage } from "../account/github-sign-in-error.ts";
import { GitHubMark } from "../account/github-mark.tsx";
import { useGitHubApp } from "../account/use-github-app.ts";
import { useLinkGitHub } from "../account/use-link-github.ts";
import { useLinkedGitHubAccount } from "../account/use-linked-github-account.ts";
import { useConnections } from "../connections/use-connections.ts";
import { runApi } from "../shared/api.ts";
import { connectionIdOf, connectionItemsOf, NOT_CONNECTED } from "./connection-items.ts";
import { githubInstallUrl } from "./github-install-url.ts";
import { useRepositories } from "./use-repositories.ts";

const SEARCH_DELAY_MILLISECONDS = 300;

const pushedAtFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const isGitHubLinkBroken = (error: Error | null) => error instanceof GitHubLinkBroken;

/** The value once it has stopped changing for `milliseconds`, so typing asks GitHub once. */
function useSettledValue(value: string, milliseconds: number) {
  const [settledValue, setSettledValue] = useState(value);
  useEffect(() => {
    const timeout = setTimeout(() => setSettledValue(value), milliseconds);
    return () => clearTimeout(timeout);
  }, [value, milliseconds]);
  return settledValue;
}

const isAdded = (
  gitHubRepositoryMatch: GitHubRepositoryMatch,
  organizationRepositories: ReadonlyArray<RepositoryDetails> | undefined,
) =>
  (organizationRepositories ?? []).some(
    (organizationRepository) =>
      organizationRepository.githubId === gitHubRepositoryMatch.githubId ||
      `${organizationRepository.owner}/${organizationRepository.name}`.toLowerCase() ===
        `${gitHubRepositoryMatch.owner}/${gitHubRepositoryMatch.name}`.toLowerCase(),
  );

/** Why a repository can't be added, or null when it can. */
const refusalOf = (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
  if (!gitHubRepositoryMatch.private) return null;
  if (gitHubRepositoryMatch.installationId === null) {
    return `Install sbx's GitHub App on ${gitHubRepositoryMatch.owner} to add it.`;
  }
  if (!gitHubRepositoryMatch.canPush) return "Adding a private repository takes push access.";
  return null;
};

const reachOf = (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
  if (gitHubRepositoryMatch.private) return "Private";
  if (gitHubRepositoryMatch.installationId === null) {
    return "Public · read-only in sandboxes";
  }
  return "Public";
};

const descriptionOf = (gitHubRepositoryMatch: GitHubRepositoryMatch) => {
  if (gitHubRepositoryMatch.pushedAt === null) return reachOf(gitHubRepositoryMatch);
  return `${reachOf(gitHubRepositoryMatch)} · pushed ${pushedAtFormat.format(gitHubRepositoryMatch.pushedAt)}`;
};

function MatchRow({
  gitHubRepositoryMatch,
  added,
  adding,
  addingAny,
  onAdd,
}: {
  gitHubRepositoryMatch: GitHubRepositoryMatch;
  added: boolean;
  adding: boolean;
  addingAny: boolean;
  onAdd: () => void;
}) {
  const refusal = refusalOf(gitHubRepositoryMatch);
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        {gitHubRepositoryMatch.private && <LockIcon />}
        {!gitHubRepositoryMatch.private && <FolderGit2Icon />}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {gitHubRepositoryMatch.owner}/{gitHubRepositoryMatch.name}
        </ItemTitle>
        <ItemDescription>{refusal ?? descriptionOf(gitHubRepositoryMatch)}</ItemDescription>
      </ItemContent>
      <ItemActions>
        {added && (
          <Button size="sm" variant="ghost" disabled>
            Added
          </Button>
        )}
        {!added && refusal === null && (
          <Button size="sm" variant="outline" disabled={addingAny} onClick={onAdd}>
            {adding && <Spinner />}
            Add
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}

export function AddRepositoryDialog({ defaultOpen }: { defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState("");
  const [connection, setConnection] = useState<string>(NOT_CONNECTED);
  const searchedQuery = useSettledValue(query.trim(), SEARCH_DELAY_MILLISECONDS);
  const { error: linkError } = useSearch({ strict: false });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const connections = useConnections();
  const organizationRepositories = useRepositories();
  const githubApp = useGitHubApp();
  const linkedGitHubAccount = useLinkedGitHubAccount(open && Boolean(githubApp.data));
  const linkGitHub = useLinkGitHub("/repositories?add=repository");
  const gitHubRepositoryMatches = useQuery({
    queryKey: ["github-repositories", searchedQuery],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.github.searchGitHubRepositories({ query: { query: searchedQuery } }),
        signal,
      ),
    enabled: open,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const addRepository = useMutation({
    mutationFn: (gitHubRepositoryMatch: GitHubRepositoryMatch) =>
      runApi((client) =>
        client.repository.add({
          payload: {
            owner: gitHubRepositoryMatch.owner,
            name: gitHubRepositoryMatch.name,
            connectionId: connectionIdOf(connection),
          },
        }),
      ),
    onSuccess: (addedRepository) => {
      setOpen(false);
      setQuery("");
      void queryClient.invalidateQueries({ queryKey: ["repositories"] });
      if (addedRepository.connectionId !== null) {
        toast.info(
          `Building the template of ${addedRepository.owner}/${addedRepository.name}, so its sandboxes start faster.`,
        );
      }
      return navigate({
        to: "/repositories/$repositoryId",
        params: { repositoryId: addedRepository.id },
      });
    },
  });
  const connectionItems = connectionItemsOf(connections.data);
  const linkBroken =
    isGitHubLinkBroken(linkedGitHubAccount.error) ||
    isGitHubLinkBroken(gitHubRepositoryMatches.error);
  const notLinked = Boolean(githubApp.data) && linkedGitHubAccount.data === null;
  const matches = gitHubRepositoryMatches.data ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen && addRepository.isError) addRepository.reset();
        setOpen(nextOpen);
      }}
    >
      <DialogTrigger render={<Button />}>
        <PlusIcon />
        Add repository
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <FieldGroup>
          <DialogHeader>
            <DialogTitle>Add a repository</DialogTitle>
            <DialogDescription>
              {githubApp.data &&
                "Search the repositories you can reach on GitHub, or paste owner/name of a public one."}
              {!githubApp.data && "Paste owner/name or the GitHub URL of a public repository."} You
              write its recipe next.
            </DialogDescription>
          </DialogHeader>
          <InputGroup>
            <InputGroupInput
              aria-label="Search repositories"
              placeholder="Search, or paste owner/name"
              autoComplete="off"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (addRepository.isError) addRepository.reset();
              }}
            />
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            {gitHubRepositoryMatches.isFetching && (
              <InputGroupAddon align="inline-end">
                <Spinner />
              </InputGroupAddon>
            )}
          </InputGroup>
          {linkError !== undefined && (
            <Alert variant="destructive">
              <AlertDescription>{githubSignInErrorMessage(linkError)}</AlertDescription>
            </Alert>
          )}
          {notLinked && (
            <Item variant="muted" size="sm">
              <ItemMedia variant="icon">
                <GitHubMark />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Link GitHub to list your repositories</ItemTitle>
                <ItemDescription>Until then, paste owner/name of a public one.</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={linkGitHub.isPending || linkGitHub.isSuccess}
                  onClick={() => linkGitHub.mutate()}
                >
                  <GitHubMark />
                  Link GitHub
                </Button>
              </ItemActions>
            </Item>
          )}
          {linkBroken && (
            <Item variant="muted" size="sm">
              <ItemMedia variant="icon">
                <GitHubMark />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>GitHub no longer accepts your link</ItemTitle>
                <ItemDescription>Link it again to list your repositories.</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={linkGitHub.isPending || linkGitHub.isSuccess}
                  onClick={() => linkGitHub.mutate()}
                >
                  <GitHubMark />
                  Link again
                </Button>
              </ItemActions>
            </Item>
          )}
          {gitHubRepositoryMatches.isError && !linkBroken && (
            <Alert variant="destructive">
              <AlertTitle>Could not search GitHub</AlertTitle>
              <AlertDescription>{errorMessage(gitHubRepositoryMatches.error)}</AlertDescription>
            </Alert>
          )}
          {gitHubRepositoryMatches.isPending && !gitHubRepositoryMatches.isError && (
            <div className="flex justify-center py-6">
              <Spinner />
            </div>
          )}
          {gitHubRepositoryMatches.isSuccess && matches.length === 0 && searchedQuery !== "" && (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SearchXIcon />
                </EmptyMedia>
                <EmptyTitle>No repository matches {searchedQuery}</EmptyTitle>
                <EmptyDescription>
                  Check its name, or install sbx's GitHub App on the account that has it.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
          {gitHubRepositoryMatches.isSuccess &&
            matches.length === 0 &&
            searchedQuery === "" &&
            linkedGitHubAccount.isSuccess &&
            linkedGitHubAccount.data !== null && (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <GitHubMark />
                  </EmptyMedia>
                  <EmptyTitle>sbx's GitHub App isn't installed anywhere you are</EmptyTitle>
                  <EmptyDescription>
                    Install it on an account or organization to list its repositories here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          {matches.length > 0 && (
            <div className="max-h-80 overflow-y-auto rounded-md border">
              {matches.map((gitHubRepositoryMatch) => (
                <MatchRow
                  key={gitHubRepositoryMatch.githubId}
                  gitHubRepositoryMatch={gitHubRepositoryMatch}
                  added={isAdded(gitHubRepositoryMatch, organizationRepositories.data)}
                  adding={
                    addRepository.isPending &&
                    addRepository.variables.githubId === gitHubRepositoryMatch.githubId
                  }
                  addingAny={addRepository.isPending}
                  onAdd={() => addRepository.mutate(gitHubRepositoryMatch)}
                />
              ))}
            </div>
          )}
          {addRepository.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not add the repository</AlertTitle>
              <AlertDescription>{errorMessage(addRepository.error)}</AlertDescription>
            </Alert>
          )}
          <Field orientation="horizontal">
            <FieldLabel htmlFor="connection">Runs on</FieldLabel>
            <Select
              items={connectionItems}
              value={connection}
              disabled={addRepository.isPending}
              onValueChange={(value) => {
                if (value !== null) setConnection(value);
              }}
            >
              <SelectTrigger id="connection" className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {connectionItems.map((connectionItem) => (
                  <SelectItem key={connectionItem.value} value={connectionItem.value}>
                    {connectionItem.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <DialogFooter>
            {githubApp.data && (
              <FieldDescription className="mr-auto self-center">
                Missing a repository?{" "}
                <a href={githubInstallUrl(githubApp.data.slug, "/repositories?add=repository")}>
                  Install sbx on GitHub
                </a>
              </FieldDescription>
            )}
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
          </DialogFooter>
        </FieldGroup>
      </DialogContent>
    </Dialog>
  );
}
