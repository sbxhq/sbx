import {
  GitHubLinkBroken,
  ImageStatuses,
  type ConnectionDetails,
  type RepositoryDetails,
  type RepositoryId,
} from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { ChevronDownIcon, GitBranchIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { GitHubMark } from "../account/github-mark.tsx";
import { useGitHubApp } from "../account/use-github-app.ts";
import { useLinkGitHub } from "../account/use-link-github.ts";
import { useLinkedGitHubAccount } from "../account/use-linked-github-account.ts";
import { useConnections } from "../connections/use-connections.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { runApi } from "../shared/api.ts";
import { NewSandboxOnBranchDialog } from "./new-sandbox-on-branch-dialog.tsx";

/** Why no sandbox can start on the connection right now; null when one can. */
const whyNoSandboxOn = (connectionDetails: ConnectionDetails | undefined) => {
  if (connectionDetails === undefined) return "not connected";
  if (connectionDetails.unavailableUntil !== null) return "unavailable";
  if (connectionDetails.baseImageBuiltAt !== null) return null;
  if (connectionDetails.baseImageStatus === ImageStatuses.Building) return "building image";
  return "no image";
};

/**
 * Offered to someone whose sandboxes can't push yet, since git and gh in them act as the person who
 * created them; creating one without it still works, read-only.
 */
function LinkGitHubOffer() {
  const { pathname } = useLocation();
  const githubApp = useGitHubApp();
  const linkedGitHubAccount = useLinkedGitHubAccount(Boolean(githubApp.data));
  const linkGitHub = useLinkGitHub(pathname);
  const linkBroken = linkedGitHubAccount.error instanceof GitHubLinkBroken;
  if (!linkBroken && !(linkedGitHubAccount.isSuccess && linkedGitHubAccount.data === null)) {
    return null;
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Your sandboxes can&apos;t push yet</DropdownMenuLabel>
        <DropdownMenuItem
          disabled={linkGitHub.isPending || linkGitHub.isSuccess}
          onClick={() => linkGitHub.mutate()}
        >
          <GitHubMark />
          {linkBroken && "Link GitHub again"}
          {!linkBroken && "Link GitHub"}
        </DropdownMenuItem>
      </DropdownMenuGroup>
    </>
  );
}

/** Starts a sandbox of a repository, on the connection it runs on. */
export function NewSandboxButton() {
  const queryClient = useQueryClient();
  const [choosingBranch, setChoosingBranch] = useState(false);
  const connections = useConnections();
  const repositories = useRepositories();
  const createSandbox = useMutation({
    mutationFn: (repositoryId: RepositoryId) =>
      runApi((client) => client.sandbox.create({ payload: { repositoryId } })),
    onSuccess: () => {
      toast.success("Creating your sandbox");
      return queryClient.invalidateQueries({ queryKey: ["sandboxes"] });
    },
    onError: (error) => toast.error(`Could not create a sandbox: ${errorMessage(error)}`),
  });
  const organizationConnections = connections.data ?? [];
  const organizationRepositories = repositories.data ?? [];
  const connectionOf = (repositoryDetails: RepositoryDetails) => {
    return organizationConnections.find(
      (organizationConnection) => organizationConnection.id === repositoryDetails.connectionId,
    );
  };
  const startableRepositories = organizationRepositories.filter(
    (repositoryDetails) => whyNoSandboxOn(connectionOf(repositoryDetails)) === null,
  );

  if (organizationRepositories.length === 0) {
    return (
      <Button disabled>
        <PlusIcon />
        New sandbox
      </Button>
    );
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button disabled={createSandbox.isPending} />}>
          <PlusIcon />
          New sandbox
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Start it from</DropdownMenuLabel>
            {organizationRepositories.map((repositoryDetails) => {
              const repositoryConnection = connectionOf(repositoryDetails);
              const whyNot = whyNoSandboxOn(repositoryConnection);
              return (
                <DropdownMenuItem
                  key={repositoryDetails.id}
                  disabled={whyNot !== null}
                  onClick={() => createSandbox.mutate(repositoryDetails.id)}
                >
                  {repositoryDetails.owner}/{repositoryDetails.name}
                  <DropdownMenuShortcut>
                    {whyNot ?? repositoryConnection?.providerName}
                  </DropdownMenuShortcut>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={startableRepositories.length === 0}
            onClick={() => setChoosingBranch(true)}
          >
            <GitBranchIcon />
            On a branch…
          </DropdownMenuItem>
          <LinkGitHubOffer />
        </DropdownMenuContent>
      </DropdownMenu>
      <NewSandboxOnBranchDialog
        open={choosingBranch}
        onOpenChange={setChoosingBranch}
        startableRepositories={startableRepositories}
      />
    </>
  );
}
