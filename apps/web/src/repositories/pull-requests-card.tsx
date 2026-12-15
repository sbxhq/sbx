import {
  PREVIEW_LABEL,
  PullRequestSandboxSetting,
  PullRequestSandboxSettings,
  type RepositoryDetails,
  type RepositoryId,
} from "@sbx/contract";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@sbx/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { useRepository } from "./use-repository.ts";

const SETTING_ITEMS: ReadonlyArray<{
  readonly value: PullRequestSandboxSetting;
  readonly label: string;
}> = [
  { value: PullRequestSandboxSettings.Off, label: "None" },
  { value: PullRequestSandboxSettings.Labelled, label: `Labelled “${PREVIEW_LABEL}”` },
  { value: PullRequestSandboxSettings.All, label: "Every pull request" },
];

function SettingDescription(props: {
  readonly pullRequestSandboxSetting: PullRequestSandboxSetting;
  readonly installed: boolean;
  readonly addedWithPushAccess: boolean;
}) {
  if (!props.addedWithPushAccess) {
    return (
      <FieldDescription>
        None can: whoever added this repository couldn&apos;t push to it, so sbx doesn&apos;t act on
        it through its GitHub App. Someone who can push removes it and adds it again.
      </FieldDescription>
    );
  }
  if (!props.installed) {
    return (
      <FieldDescription>
        sbx hears of pull requests through its GitHub App, which isn&apos;t installed on this
        repository.
      </FieldDescription>
    );
  }
  if (props.pullRequestSandboxSetting === PullRequestSandboxSettings.Off) {
    return (
      <FieldDescription>
        None get one. Start a sandbox on a pull request&apos;s branch from New sandbox instead.
      </FieldDescription>
    );
  }
  if (props.pullRequestSandboxSetting === PullRequestSandboxSettings.All) {
    return (
      <FieldDescription>
        Each open pull request gets one, on each commit a member pushed. Anyone else&apos;s commit
        waits until a member adds the <code>{PREVIEW_LABEL}</code> label.
      </FieldDescription>
    );
  }
  return (
    <FieldDescription>
      Each open pull request labelled <code>{PREVIEW_LABEL}</code> gets one, on a commit a member
      pushed or labelled. Removing the label deletes it.
    </FieldDescription>
  );
}

const isPullRequestSandboxSetting = Schema.is(PullRequestSandboxSetting);

function PullRequestSandboxesField(props: { readonly repository: RepositoryDetails }) {
  const { repository } = props;
  const queryClient = useQueryClient();
  const changePullRequestSandboxes = useMutation({
    mutationFn: (pullRequestSandboxSetting: PullRequestSandboxSetting) =>
      runApi((client) =>
        client.repository.changePullRequestSandboxes({
          params: { repositoryId: repository.id },
          payload: { pullRequestSandboxes: pullRequestSandboxSetting },
        }),
      ),
    onError: (error) =>
      toast.error(`Could not change which pull requests get one: ${errorMessage(error)}`),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["repositories"] }),
        queryClient.invalidateQueries({ queryKey: ["sandboxes"] }),
      ]),
  });
  const installed = repository.githubInstallationId !== null;

  return (
    <Field orientation="horizontal" data-disabled={!installed}>
      <FieldContent>
        <FieldLabel htmlFor="pull-request-sandboxes">Which get a sandbox</FieldLabel>
        <SettingDescription
          pullRequestSandboxSetting={repository.pullRequestSandboxes}
          installed={installed}
          addedWithPushAccess={repository.addedWithPushAccess}
        />
      </FieldContent>
      <Select
        items={SETTING_ITEMS}
        value={repository.pullRequestSandboxes}
        disabled={!installed || changePullRequestSandboxes.isPending}
        onValueChange={(value) => {
          if (isPullRequestSandboxSetting(value)) changePullRequestSandboxes.mutate(value);
        }}
      >
        <SelectTrigger id="pull-request-sandboxes" className="w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SETTING_ITEMS.map((settingItem) => (
            <SelectItem key={settingItem.value} value={settingItem.value}>
              {settingItem.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** Which of the repository's pull requests get a sandbox of their own. */
export function PullRequestsCard(props: { readonly repositoryId: RepositoryId }) {
  const repository = useRepository(props.repositoryId);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pull requests</CardTitle>
        <CardDescription>
          A pull request&apos;s sandbox runs its branch and moves to each push. sbx keeps one
          comment on the pull request with its previews, and deletes the sandbox when the pull
          request closes. Pull requests from forks get none.
        </CardDescription>
      </CardHeader>
      {repository.isSuccess && (
        <CardContent>
          <PullRequestSandboxesField repository={repository.data} />
        </CardContent>
      )}
    </Card>
  );
}
