import {
  type RepositoryDetails,
  type RepositoryId,
  type TemplateDetails,
  ImageStatuses,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Badge } from "@sbx/ui/components/badge";
import { Button } from "@sbx/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@sbx/ui/components/tooltip";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useConnections } from "../connections/use-connections.ts";
import { runApi } from "../shared/api.ts";
import { BuildLog } from "../shared/build-log.tsx";
import { RunsOnField } from "./runs-on-field.tsx";
import { useRepository } from "./use-repository.ts";
import { useTemplate } from "./use-template.ts";

const builtAtLabel = (builtAt: Date) =>
  builtAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** As GitHub shortens a commit's id. */
const shortCommit = (commit: string) => commit.slice(0, 7);

const templateDescriptionOf = (
  connected: boolean,
  templateDetails: TemplateDetails | null,
  providerName: string,
  repositoryDetails: RepositoryDetails,
): ReactNode => {
  if (!connected) return "Choose the connection it runs on; sbx builds its template there.";
  if (templateDetails === null) {
    return `Not built on ${providerName} yet. Until it is, sandboxes start from the base image and run the recipe first.`;
  }
  if (templateDetails.refreshing) {
    return `Refreshing on ${providerName}: the newest commit fetched and the recipe's prepare run again on the template.`;
  }
  if (templateDetails.status === ImageStatuses.Building) {
    return `Building on ${providerName}: the recipe's image with the repository checked out and its tools installed.`;
  }
  if (templateDetails.status === ImageStatuses.Failed && templateDetails.builtAt !== null) {
    return `The last build failed. Sandboxes start from the one built ${builtAtLabel(templateDetails.builtAt)}.`;
  }
  if (templateDetails.status === ImageStatuses.Failed) {
    return "The last build failed. Sandboxes start from the base image and run the recipe first.";
  }
  if (templateDetails.builtAt === null || !templateDetails.upToDate) {
    return "The recipe changed since it was built. Rebuild it so sandboxes start from the new recipe.";
  }
  const { builtCommit, defaultBranchHead } = templateDetails;
  if (templateDetails.behind && builtCommit !== null && defaultBranchHead !== null) {
    const { owner, name, defaultBranch } = repositoryDetails;
    return (
      <>
        Built from <code>{shortCommit(builtCommit)}</code>; {defaultBranch} is at{" "}
        <code>{shortCommit(defaultBranchHead)}</code> now, and sbx refreshes it overnight.{" "}
        <a
          href={`https://github.com/${owner}/${name}/compare/${builtCommit}...${defaultBranchHead}`}
        >
          See what changed
        </a>
      </>
    );
  }
  if (builtCommit !== null) {
    return (
      <>
        Built {builtAtLabel(templateDetails.builtAt)} from <code>{shortCommit(builtCommit)}</code>{" "}
        on {providerName}. Sandboxes start from it.
      </>
    );
  }
  return `Built ${builtAtLabel(templateDetails.builtAt)} on ${providerName}. Sandboxes start from it.`;
};

function TemplateBadge(props: {
  readonly connected: boolean;
  readonly templateDetails: TemplateDetails | null;
}) {
  const { templateDetails } = props;
  if (!props.connected) return <Badge variant="outline">Not connected</Badge>;
  if (templateDetails === null) return <Badge variant="outline">Not built</Badge>;
  if (templateDetails.refreshing) {
    return (
      <Badge variant="secondary">
        <Spinner />
        Refreshing
      </Badge>
    );
  }
  if (templateDetails.status === ImageStatuses.Building) {
    return (
      <Badge variant="secondary">
        <Spinner />
        Building
      </Badge>
    );
  }
  if (templateDetails.status === ImageStatuses.Failed) {
    return <Badge variant="destructive">Failed</Badge>;
  }
  if (!templateDetails.upToDate) return <Badge variant="outline">Out of date</Badge>;
  if (templateDetails.behind) return <Badge variant="outline">Behind</Badge>;
  return <Badge variant="secondary">Built</Badge>;
}

function TemplateLogView(props: {
  readonly repositoryId: RepositoryId;
  readonly building: boolean;
}) {
  const templateLog = useQuery({
    // Keyed by whether it builds, so the log is fetched once more when a build ends: its last
    // lines, the failure's included, came after the last poll.
    queryKey: ["repositories", props.repositoryId, "template", "log", props.building],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.repository.templateLog({ params: { repositoryId: props.repositoryId } }),
        signal,
      ),
    refetchInterval: () => {
      if (props.building) return 2000;
      return false;
    },
    placeholderData: (previousLog) => previousLog,
  });
  const log = templateLog.data?.log ?? "";
  if (log === "") return null;
  return <BuildLog log={log} />;
}

export function TemplateCard(props: { readonly repositoryId: RepositoryId }) {
  const queryClient = useQueryClient();
  const repository = useRepository(props.repositoryId);
  const template = useTemplate(props.repositoryId);
  const connections = useConnections();
  const connected = repository.data?.connectionId != null;
  const templateDetails = template.data ?? null;
  const providerName =
    connections.data?.find(
      (organizationConnection) => organizationConnection.id === templateDetails?.connectionId,
    )?.providerName ?? "its connection";
  const building = templateDetails?.status === ImageStatuses.Building;
  const showsLog = building || templateDetails?.status === ImageStatuses.Failed;
  const reloadTemplate = () =>
    queryClient.invalidateQueries({ queryKey: ["repositories", props.repositoryId, "template"] });
  const buildTemplate = useMutation({
    mutationFn: () =>
      runApi((client) =>
        client.repository.buildTemplate({ params: { repositoryId: props.repositoryId } }),
      ),
    onError: (error) => toast.error(`Could not build the template: ${errorMessage(error)}`),
    onSettled: reloadTemplate,
  });
  const refreshTemplate = useMutation({
    mutationFn: () =>
      runApi((client) =>
        client.repository.refreshTemplate({ params: { repositoryId: props.repositoryId } }),
      ),
    onError: (error) => toast.error(`Could not refresh the template: ${errorMessage(error)}`),
    onSettled: reloadTemplate,
  });
  const starting = buildTemplate.isPending || refreshTemplate.isPending;
  // Behind, refreshing is what the card asks for.
  let refreshVariant: "default" | "outline" = "outline";
  if (templateDetails?.behind && templateDetails.upToDate) refreshVariant = "default";
  let buildLabel = "Build";
  if (templateDetails?.builtAt) buildLabel = "Rebuild";
  // A build that seems stuck can be started again; sbx refuses while it still runs.
  if (building) buildLabel = "Restart";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Template</CardTitle>
        <CardDescription>
          {template.isSuccess &&
            repository.isSuccess &&
            templateDescriptionOf(connected, templateDetails, providerName, repository.data)}
        </CardDescription>
        <CardAction>
          <div className="flex items-center gap-2">
            {template.isSuccess && repository.isSuccess && (
              <TemplateBadge connected={connected} templateDetails={templateDetails} />
            )}
            {templateDetails?.refreshable && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant={refreshVariant}
                      size="sm"
                      disabled={starting}
                      onClick={() => refreshTemplate.mutate()}
                    />
                  }
                >
                  Refresh
                </TooltipTrigger>
                <TooltipContent>
                  Fetches the newest commit of {repository.data?.defaultBranch ?? "its branch"} and
                  runs the recipe's prepare again on this template, instead of building it over.
                </TooltipContent>
              </Tooltip>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={!template.isSuccess || !connected || starting}
              onClick={() => buildTemplate.mutate()}
            >
              {buildLabel}
            </Button>
          </div>
        </CardAction>
      </CardHeader>
      {repository.isSuccess && (
        <CardContent>
          <RunsOnField repository={repository.data} />
        </CardContent>
      )}
      {template.isPending && (
        <CardContent>
          <Spinner />
        </CardContent>
      )}
      {template.isError && (
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Could not load the template</AlertTitle>
            <AlertDescription>{errorMessage(template.error)}</AlertDescription>
          </Alert>
        </CardContent>
      )}
      {templateDetails?.status === ImageStatuses.Failed && templateDetails.error !== null && (
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>The build failed</AlertTitle>
            <AlertDescription>{templateDetails.error}</AlertDescription>
          </Alert>
        </CardContent>
      )}
      {showsLog && (
        <CardContent>
          <TemplateLogView repositoryId={props.repositoryId} building={building} />
        </CardContent>
      )}
    </Card>
  );
}
