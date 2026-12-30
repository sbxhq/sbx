import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type ConnectionId,
  PLAN_LIMITS,
  PLAN_NAMES,
  Plans,
  PREVIEW_LABEL,
  PreviewAccess,
  PreviewAccesses,
  PullRequestSandboxSetting,
  PullRequestSandboxSettings,
  type RepositoryDetails,
  fullNameOf,
} from "@sbx/contract";
import { Alert, AlertAction, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Tray } from "@sbx/ui/components/tray";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { TriangleAlertIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { billingQuery } from "../billing/use-billing.ts";
import { useConnections } from "../connections/use-connections.ts";
import { sandboxesQuery } from "../sandboxes/use-sandboxes.ts";
import { runApi } from "../shared/run-api.ts";
import { SettingControl } from "../shared/setting-control.tsx";
import { SettingLabel } from "../shared/setting-label.tsx";
import { SettingRow } from "../shared/setting-row.tsx";
import { SettingSelect } from "../shared/setting-select.tsx";
import { TypeNameDialog } from "../shared/type-name-dialog.tsx";
import { connectionIdOf, NOT_CONNECTED } from "./connection-items.ts";
import { repositoriesQuery } from "./use-repositories.ts";
import { repositoryQuery } from "./use-repository.ts";
import { repositoryVariablesQuery } from "./use-repository-variables.ts";
import { useSlug } from "../organizations/use-slug.ts";

const ACCESS_ITEMS = [
  { value: PreviewAccesses.Public, label: "Anyone with the link" },
  { value: PreviewAccesses.Organization, label: "Only your team" },
];

const PULL_REQUEST_ITEMS = [
  { value: PullRequestSandboxSettings.Off, label: "None" },
  { value: PullRequestSandboxSettings.Labelled, label: `Labelled ${PREVIEW_LABEL}` },
  { value: PullRequestSandboxSettings.All, label: "Every pull request" },
];

const isPreviewAccess = Schema.is(PreviewAccess);
const isPullRequestSandboxSetting = Schema.is(PullRequestSandboxSetting);

type SettingChange =
  | { connectionId: ConnectionId | null }
  | { previewAccess: PreviewAccess }
  | { pullRequestSandboxes: PullRequestSandboxSetting };

/**
 * Where it runs, who opens its previews, which pull requests get a sandbox, then deleting it, in
 * one tray. A choice saves as it's made: the tray shows it at once and takes it back, with a
 * message, if sbx refuses it.
 */
export function RepositorySettings(props: { repository: RepositoryDetails }) {
  const slug = useSlug();
  const { repository } = props;
  const queryClient = useQueryClient();
  const connections = useConnections();
  const manage = useAllows("manageRepositorySettings");
  const currentAccount = useCurrentAccount();
  const queryKey = repositoryQuery(repository.id).queryKey;
  const params = { params: { repositoryId: repository.id } };
  const changeSetting = useMutation({
    mutationFn: async (settingChange: SettingChange) => {
      if ("connectionId" in settingChange) {
        await runApi((client) =>
          client.repository.changeConnection({ ...params, payload: settingChange }),
        );
      }
      if ("previewAccess" in settingChange) {
        await runApi((client) =>
          client.repository.changePreviewAccess({ ...params, payload: settingChange }),
        );
      }
      if ("pullRequestSandboxes" in settingChange) {
        await runApi((client) =>
          client.repository.changePullRequestSandboxes({ ...params, payload: settingChange }),
        );
      }
      captureAnalyticsEvent("repository setting changed", {
        setting: Object.keys(settingChange).join(","),
      });
    },
    onMutate: async (settingChange) => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData(queryKey);
      if (before !== undefined) queryClient.setQueryData(queryKey, { ...before, ...settingChange });
      return { before };
    },
    onError: (error, _settingChange, context) => {
      if (context?.before !== undefined) queryClient.setQueryData(queryKey, context.before);
      toast.error(`Couldn't change it: ${errorMessage(error)}`);
    },
    onSettled: async (_data, _error, settingChange) => {
      if ("pullRequestSandboxes" in settingChange) {
        await queryClient.invalidateQueries({ queryKey: sandboxesQuery.queryKey });
      }
      await queryClient.invalidateQueries({ queryKey: repositoriesQuery.queryKey, exact: true });
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const plan = currentAccount.data?.currentOrganization.plan ?? Plans.Free;
  const privatePreviews = PLAN_LIMITS[plan].privatePreviews;
  const pullRequestSandboxes = PLAN_LIMITS[plan].pullRequestSandboxes;
  let previewNote: React.ReactNode = null;
  if (!privatePreviews) previewNote = <NeedsPro what="Only your team" />;
  let pullRequestNote: React.ReactNode = null;
  if (repository.githubInstallationId === null) pullRequestNote = "Needs sbx's GitHub App on it.";
  if (!repository.addedWithPushAccess)
    pullRequestNote = "Someone who can push should add it again.";
  if (!pullRequestSandboxes) pullRequestNote = <NeedsPro what="Sandboxes for pull requests" />;
  // The alert above the tray says why.
  const pushAccessLost = repository.pushAccessLostAt !== null;
  if (pushAccessLost) pullRequestNote = null;
  let connectionItems = (connections.data ?? []).map((each) => ({
    value: String(each.id),
    label: each.providerName,
  }));
  if (repository.connectionId === null) {
    connectionItems = [{ value: NOT_CONNECTED, label: "Not set" }, ...connectionItems];
  }
  const disabled = !manage.allowed;
  let runsOnNote: string | null = null;
  if (disabled) runsOnNote = manage.whoMay;
  return (
    <>
      {pushAccessLost && (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>No push access</AlertTitle>
          <AlertAction>
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link to="/$slug/settings/$section" params={{ slug, section: "profile" }} />}
            >
              Link GitHub
            </Button>
          </AlertAction>
        </Alert>
      )}
      <Tray render={<div />} aria-label="Repository settings">
        <SettingRow>
          <SettingLabel label="Runs on" htmlFor="runs-on">
            {runsOnNote}
          </SettingLabel>
          <SettingControl>
            <SettingSelect
              id="runs-on"
              items={connectionItems}
              value={repository.connectionId ?? NOT_CONNECTED}
              disabled={disabled}
              onChange={(value) => changeSetting.mutate({ connectionId: connectionIdOf(value) })}
            />
          </SettingControl>
        </SettingRow>
        <SettingRow>
          <SettingLabel label="Who opens previews" htmlFor="preview-access">
            {previewNote}
          </SettingLabel>
          <SettingControl>
            <SettingSelect
              id="preview-access"
              items={ACCESS_ITEMS}
              value={repository.previewAccess}
              disabled={disabled || !privatePreviews}
              onChange={(value) => {
                if (isPreviewAccess(value)) changeSetting.mutate({ previewAccess: value });
              }}
            />
          </SettingControl>
        </SettingRow>
        <SettingRow>
          <SettingLabel label="Pull requests with a sandbox" htmlFor="pull-request-sandboxes">
            {pullRequestNote}
          </SettingLabel>
          <SettingControl>
            <SettingSelect
              id="pull-request-sandboxes"
              items={PULL_REQUEST_ITEMS}
              value={repository.pullRequestSandboxes}
              disabled={disabled || pushAccessLost || pullRequestNote !== null}
              onChange={(value) => {
                if (isPullRequestSandboxSetting(value))
                  changeSetting.mutate({ pullRequestSandboxes: value });
              }}
            />
          </SettingControl>
        </SettingRow>
        <DeleteRepository repository={repository} allowed={manage.allowed} />
      </Tray>
    </>
  );
}

/** A paid feature on Free: which plan has it, and the way there for who pays. */
function NeedsPro(props: { what: string }) {
  const slug = useSlug();
  const manageBilling = useAllows("manageBilling");
  if (!manageBilling.allowed)
    return `${props.what} needs ${PLAN_NAMES[Plans.Pro]}. ${manageBilling.whoMay}`;
  return (
    <>
      {props.what} needs {PLAN_NAMES[Plans.Pro]}.{" "}
      <Link
        to="/$slug/settings/$section"
        params={{ slug, section: "billing" }}
        className="ix-link text-foreground"
      >
        Upgrade
      </Link>
    </>
  );
}

function DeleteRepository(props: { repository: RepositoryDetails; allowed: boolean }) {
  const slug = useSlug();
  const { repository } = props;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const fullName = fullNameOf(repository);
  return (
    <>
      <SettingRow>
        <SettingLabel label="Delete repository">
          Its recipe, environment variables and template go. Your code on GitHub stays.
        </SettingLabel>
        <SettingControl>
          <Button variant="destructive" disabled={!props.allowed} onClick={() => setDeleting(true)}>
            Delete
          </Button>
        </SettingControl>
      </SettingRow>
      <TypeNameDialog
        open={deleting}
        onOpenChange={setDeleting}
        name={fullName}
        title={`Delete ${fullName}`}
        description="Everything but your code on GitHub is gone for good."
        confirmLabel="Delete repository"
        onConfirm={async () => {
          await runApi((client) =>
            client.repository.remove({ params: { repositoryId: repository.id } }),
          );
          captureAnalyticsEvent("repository removed");
          await navigate({ to: "/$slug/repositories", params: { slug } });
          queryClient.removeQueries({ queryKey: repositoryQuery(repository.id).queryKey });
          queryClient.removeQueries({ queryKey: repositoryVariablesQuery(repository.id).queryKey });
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: repositoriesQuery.queryKey, exact: true }),
            queryClient.invalidateQueries({ queryKey: billingQuery.queryKey }),
            queryClient.invalidateQueries({ queryKey: sandboxesQuery.queryKey }),
          ]);
        }}
      />
    </>
  );
}
