import {
  letsIn,
  type SandboxAction,
  type SandboxDetails,
  SandboxStates,
  ServiceResourceStatuses,
} from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import { DropdownMenuItem, DropdownMenuSeparator } from "@sbx/ui/components/dropdown-menu";
import { TableCell, TableRow } from "@sbx/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  DatabaseIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  HistoryIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  RotateCwIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { RowActions } from "../people/row-actions.tsx";
import { useMembers } from "../people/use-members.ts";
import { runApi } from "../shared/api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { ConnectDialog } from "./connect-dialog.tsx";
import { SandboxHistorySheet } from "./sandbox-history-sheet.tsx";
import { SandboxResourcesSheet } from "./sandbox-resources-sheet.tsx";
import { SandboxStatusBadge } from "./sandbox-status-badge.tsx";
import { useSandboxResources } from "./use-sandbox-resources.ts";
import { useConnections } from "../connections/use-connections.ts";
import { useRepositories } from "../repositories/use-repositories.ts";

const ACTION_LABELS: { readonly [Action in SandboxAction]: string } = {
  pause: "Pause",
  resume: "Resume",
  restart: "Restart",
  delete: "Delete",
};

const ACTION_ICONS = {
  pause: PauseIcon,
  resume: PlayIcon,
  restart: RotateCwIcon,
  delete: Trash2Icon,
} as const;

const runAction = (sandboxDetails: SandboxDetails, sandboxAction: SandboxAction) => {
  const params = { params: { sandboxId: sandboxDetails.id } };
  if (sandboxAction === "pause") return runApi((client) => client.sandbox.pause(params));
  if (sandboxAction === "resume") return runApi((client) => client.sandbox.resume(params));
  if (sandboxAction === "restart") return runApi((client) => client.sandbox.restart(params));
  return runApi((client) => client.sandbox.delete(params));
};

const problemOf = (sandboxDetails: SandboxDetails) => {
  if (sandboxDetails.applicationDetail !== null) return sandboxDetails.applicationDetail;
  if (sandboxDetails.stateDetail === null) return null;
  if (sandboxDetails.stateDetail._tag === "ProviderMissing")
    return "The VM is gone at the provider.";
  return `${sandboxDetails.stateDetail.operation} failed: ${sandboxDetails.stateDetail.message}`;
};

const onlyLabelOf = (youCreatedIt: boolean, creatorName: string | null) => {
  if (youCreatedIt) return "Only you";
  return `Only ${creatorName ?? "its creator"}`;
};

function PreviewLinks(props: { sandbox: SandboxDetails }) {
  if (props.sandbox.previews.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {props.sandbox.previews.map((sandboxPreview) => (
        <a
          key={sandboxPreview.name}
          href={sandboxPreview.url}
          target="_blank"
          rel="noreferrer"
          title={`Port ${sandboxPreview.port}; opening it wakes a paused sandbox`}
          className="inline-flex items-center gap-1 text-muted-foreground hover:underline"
        >
          {sandboxPreview.name}
          <ExternalLinkIcon className="size-3" />
        </a>
      ))}
    </div>
  );
}

export function SandboxRow(props: { sandbox: SandboxDetails }) {
  const queryClient = useQueryClient();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [showingHistory, setShowingHistory] = useState(false);
  const [showingResources, setShowingResources] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const sandboxResources = useSandboxResources(props.sandbox.id);
  const detachedCount =
    sandboxResources.data?.filter(
      (serviceResource) => serviceResource.status === ServiceResourceStatuses.Detached,
    ).length ?? 0;
  const changeSandbox = useMutation({
    mutationFn: (sandboxAction: SandboxAction) => runAction(props.sandbox, sandboxAction),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["sandboxes"] }),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const currentAccount = useCurrentAccount();
  const members = useMembers(currentAccount.data?.currentOrganization.id);
  // In a personal organization nobody else could get in.
  const inTeam = currentAccount.data?.currentOrganization.personal === false;
  const youCreatedIt =
    currentAccount.data !== undefined &&
    props.sandbox.createdByUserId === currentAccount.data.user.id;
  const creatorName =
    members.data?.members.find((member) => member.userId === props.sandbox.createdByUserId)?.user
      .name ?? null;
  const creatorOnly = inTeam && props.sandbox.createdByUserId !== null;
  // Until the account loads, Connect shows its commands, as the relay decides anyway.
  const letsYouIn =
    currentAccount.data === undefined || letsIn(props.sandbox, currentAccount.data.user.id);
  const problem = problemOf(props.sandbox);
  const connections = useConnections();
  const providerName = connections.data?.find(
    (connection) => connection.id === props.sandbox.connectionId,
  )?.providerName;
  const repositories = useRepositories();
  const sandboxRepository = repositories.data?.find(
    (repository) => repository.id === props.sandbox.repositoryId,
  );

  return (
    <TableRow>
      <TableCell>
        {props.sandbox.id}
        {sandboxRepository && (
          <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            <Link
              to="/repositories/$repositoryId"
              params={{ repositoryId: sandboxRepository.id }}
              className="hover:underline"
            >
              {sandboxRepository.owner}/{sandboxRepository.name}
            </Link>
            {props.sandbox.pullRequestNumber !== null && (
              <a
                href={`https://github.com/${sandboxRepository.owner}/${sandboxRepository.name}/pull/${props.sandbox.pullRequestNumber}`}
                target="_blank"
                rel="noreferrer"
                title="The pull request it previews: each push moves it to the new commit"
                className="inline-flex items-center gap-1 hover:underline"
              >
                <GitPullRequestIcon className="size-3" />#{props.sandbox.pullRequestNumber}
              </a>
            )}
            <span className="inline-flex items-center gap-1">
              <GitBranchIcon className="size-3" />
              {props.sandbox.branch}
            </span>
            {creatorOnly && (
              <span
                className="inline-flex items-center gap-1"
                title="Only its creator connects to it. Its previews keep the repository's preview access."
              >
                <LockIcon className="size-3" />
                {onlyLabelOf(youCreatedIt, creatorName)}
              </span>
            )}
          </div>
        )}
        <PreviewLinks sandbox={props.sandbox} />
      </TableCell>
      <TableCell>
        <Badge variant="outline">{providerName}</Badge>
      </TableCell>
      <TableCell>
        <SandboxStatusBadge status={props.sandbox.status} />
        {detachedCount > 0 && (
          <Badge variant="outline" className="ml-1">
            {detachedCount} detached
          </Badge>
        )}
        {problem !== null && (
          <div className="line-clamp-4 max-w-sm min-w-48 break-words whitespace-pre-wrap text-muted-foreground">
            {problem}
          </div>
        )}
        {props.sandbox.pausesAt !== null && (
          <div
            className="text-muted-foreground"
            title={`sbx pauses it after ${props.sandbox.idleTimeoutMinutes} minutes unused; opening a preview wakes it`}
          >
            Pauses{" "}
            {props.sandbox.pausesAt.toLocaleString(undefined, {
              weekday: "short",
              hour: "2-digit",
              minute: "2-digit",
            })}{" "}
            unless used
          </div>
        )}
      </TableCell>
      <TableCell>
        {props.sandbox.createdAt.toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        })}
      </TableCell>
      <TableCell className="text-right">
        <RowActions label={`Actions for ${props.sandbox.id}`}>
          {props.sandbox.state !== SandboxStates.Deleting && (
            <>
              <DropdownMenuItem onClick={() => setConnecting(true)}>
                <TerminalIcon />
                Connect
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {props.sandbox.actions
            .filter((action) => action !== "delete")
            .map((action) => {
              const Icon = ACTION_ICONS[action];
              return (
                <DropdownMenuItem key={action} onClick={() => changeSandbox.mutate(action)}>
                  <Icon />
                  {ACTION_LABELS[action]}
                </DropdownMenuItem>
              );
            })}
          <DropdownMenuItem onClick={() => setShowingHistory(true)}>
            <HistoryIcon />
            History
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setShowingResources(true)}>
            <DatabaseIcon />
            Resources
          </DropdownMenuItem>
          {props.sandbox.actions.includes("delete") && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                <Trash2Icon />
                Delete
              </DropdownMenuItem>
            </>
          )}
        </RowActions>
        <ConfirmDialog
          open={confirmingDelete}
          onOpenChange={setConfirmingDelete}
          title="Delete this sandbox?"
          description={`${props.sandbox.id}, its VM and its resources at outside services are removed, with their data. This can't be undone.`}
          confirmLabel="Delete"
          pending={changeSandbox.isPending}
          onConfirm={() =>
            changeSandbox.mutate("delete", { onSuccess: () => setConfirmingDelete(false) })
          }
        />
        <ConnectDialog
          sandbox={props.sandbox}
          letsYouIn={letsYouIn}
          creatorName={creatorName}
          open={connecting}
          onOpenChange={setConnecting}
        />
        <SandboxResourcesSheet
          sandboxId={props.sandbox.id}
          open={showingResources}
          onOpenChange={setShowingResources}
        />
        <SandboxHistorySheet
          sandboxId={props.sandbox.id}
          connectionId={props.sandbox.connectionId}
          open={showingHistory}
          onOpenChange={setShowingHistory}
        />
      </TableCell>
    </TableRow>
  );
}
