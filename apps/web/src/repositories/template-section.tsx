import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { ImageStatuses, type RepositoryId, fullNameOf } from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Spinner } from "@sbx/ui/components/spinner";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Tray, TrayRow, TrayRowDetail, TrayRowText, TrayRowTitle } from "@sbx/ui/components/tray";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type * as React from "react";

import { runApi } from "../shared/run-api.ts";
import { BuildLog } from "../shared/build-log.tsx";
import { relativeTime } from "../shared/relative-time.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { useNow } from "../shared/use-now.ts";
import { useRepository } from "./use-repository.ts";
import { templateQuery, useTemplate } from "./use-template.ts";

const shortCommit = (commit: string | null) => commit?.slice(0, 7) ?? "";

/** What every sandbox starts from: the recipe's steps, run once on the default branch. */
const templateEvent = (refresh: boolean) => {
  if (refresh) return "template refreshed";
  return "template built";
};

export function TemplateSection(props: { repositoryId: RepositoryId }) {
  const queryClient = useQueryClient();
  const repository = useRepository(props.repositoryId);
  const template = useTemplate(props.repositoryId);
  const now = useNow(false);
  const params = { params: { repositoryId: props.repositoryId } };
  const build = (refresh: boolean) => async () => {
    try {
      if (refresh) await runApi((client) => client.repository.refreshTemplate(params));
      if (!refresh) await runApi((client) => client.repository.buildTemplate(params));
      captureAnalyticsEvent(templateEvent(refresh));
    } finally {
      await queryClient.invalidateQueries({ queryKey: templateQuery(props.repositoryId).queryKey });
    }
  };
  if (template.isPending || repository.isPending) {
    return (
      <Section>
        <SectionHeader title="Template" />
        <Tray>
          <SkeletonRows>
            <TrayRowText title="Ready" detail="Built from main e41a9c2" />
          </SkeletonRows>
        </Tray>
      </Section>
    );
  }
  const branch = repository.data?.defaultBranch ?? "";
  const details = template.data ?? null;
  let mark: React.ReactNode = <StatusDot tone="idle" />;
  let title = "Not built yet";
  let detail: React.ReactNode;
  let action: React.ReactNode = (
    <BusyButton variant="outline" onAction={build(false)}>
      Build
    </BusyButton>
  );
  if (repository.data?.connectionId === null) {
    detail = "Pick where it runs first.";
    action = null;
  }
  if (details?.status === ImageStatuses.Building) {
    mark = <Spinner className="size-4" />;
    title = "Building";
    if (details.refreshing) title = "Refreshing";
    detail = `From ${branch}`;
    action = null;
  }
  if (details?.status === ImageStatuses.Failed) {
    mark = <StatusDot tone="danger" />;
    title = "The last build failed";
    detail = details.error ?? "Its log is below.";
  }
  if (details?.status === ImageStatuses.Built) {
    mark = <StatusDot tone="success" />;
    title = "Ready";
    detail = `Built from ${branch} ${shortCommit(details.builtCommit)}`;
    if (details.builtAt !== null) {
      detail = `Built from ${branch} ${shortCommit(details.builtCommit)} · ${relativeTime(details.builtAt, now)}`;
    }
    action = (
      <BusyButton variant="outline" onAction={build(false)}>
        Rebuild
      </BusyButton>
    );
    if (!details.upToDate) title = "The recipe changed since";
    if (details.upToDate && details.behind) {
      title = `Behind ${branch}`;
      const repositoryDetails = repository.data;
      detail = (
        <>
          Built from {shortCommit(details.builtCommit)}; {branch} is at{" "}
          <a
            href={
              repositoryDetails &&
              `https://github.com/${fullNameOf(repositoryDetails)}/compare/${details.builtCommit}...${details.defaultBranchHead}`
            }
            target="_blank"
            rel="noreferrer"
            className="ix-link"
          >
            {shortCommit(details.defaultBranchHead)}
          </a>
        </>
      );
      action = (
        <BusyButton variant="outline" onAction={build(details.refreshable)}>
          Refresh
        </BusyButton>
      );
    }
  }
  const building = details?.status === ImageStatuses.Building;
  return (
    <Section>
      <SectionHeader title="Template" />
      <Tray render={<div />}>
        <TrayRow render={<div />} className="flex-wrap">
          <TrayRowText className="min-w-48 flex-1" aria-live="polite">
            <TrayRowTitle>
              <span className="flex items-center gap-2">
                {mark}
                {title}
              </span>
            </TrayRowTitle>
            {detail !== undefined && <TrayRowDetail>{detail}</TrayRowDetail>}
          </TrayRowText>
          {action}
        </TrayRow>
      </Tray>
      {(building || details?.status === ImageStatuses.Failed) && (
        <TemplateLog repositoryId={props.repositoryId} building={building} />
      )}
    </Section>
  );
}

function TemplateLog(props: { repositoryId: RepositoryId; building: boolean }) {
  const templateLog = useQuery({
    // Read once more when a build ends: its last lines came after the last poll.
    queryKey: [...templateQuery(props.repositoryId).queryKey, "log", props.building],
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
  return (
    <BuildLog
      label="Template build log"
      log={templateLog.data?.log}
      empty="Waiting for the build…"
    />
  );
}
