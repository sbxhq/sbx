import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowMark, TrayRowText } from "@sbx/ui/components/tray";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";

import { useGitHubApp } from "../account/use-github-app.ts";
import { useLinkGitHub } from "../account/use-link-github.ts";
import { useLinkedGitHubAccount } from "../account/use-linked-github-account.ts";
import { useSlug } from "../organizations/use-slug.ts";
import { githubInstallUrl } from "../repositories/github-install-url.ts";
import { githubRepositoriesQuery } from "../repositories/github-repositories-query.ts";
import { GitHubMark } from "../shared/github-mark.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";

/**
 * The optional GitHub step: sbx's GitHub App on the person's repositories, after linking their
 * GitHub account when they didn't sign up with it. GitHub doesn't say where the App is installed,
 * so it counts as installed once a repository the person reaches names an installation. Both come
 * back to Get started.
 */
export function GitHubStep() {
  const slug = useSlug();
  const githubApp = useGitHubApp();
  const linked = useLinkedGitHubAccount(true);
  const linkGitHub = useLinkGitHub(`/${slug}/get-started`);
  const reached = useQuery({ ...githubRepositoriesQuery(""), enabled: Boolean(linked.data) });
  const installed = reached.data?.some((match) => match.installationId !== null) === true;
  let appLine = "Not installed";
  if (linked.data) appLine = `Not installed on @${linked.data.login}`;
  if (installed) appLine = `Installed on @${linked.data?.login ?? "GitHub"}`;
  if (githubApp.isPending || linked.isPending) {
    return (
      <Tray>
        <SkeletonRows count={2}>
          <TrayRowText title="GitHub account" />
        </SkeletonRows>
      </Tray>
    );
  }
  if (githubApp.data === null || githubApp.data === undefined) {
    return (
      <Tray>
        <RowMessage title="This sbx has no GitHub App" />
      </Tray>
    );
  }
  return (
    <Tray>
      {!linked.data && (
        <TrayRow>
          <TrayRowMark>
            <GitHubMark />
          </TrayRowMark>
          <TrayRowText className="flex-1" title="Your GitHub account" detail="Not linked" />
          <BusyButton
            variant="outline"
            leavesPage
            onAction={() => linkGitHub.mutateAsync().then(() => undefined)}
          >
            Link GitHub
          </BusyButton>
        </TrayRow>
      )}
      <TrayRow>
        <TrayRowMark>
          <img src="/favicon.svg" alt="" />
        </TrayRowMark>
        <TrayRowText className="flex-1" title="sbx's GitHub App" detail={appLine} />
        {installed && <CheckIcon aria-hidden="true" className="size-4" />}
        {!installed && (
          <Button
            variant="outline"
            disabled={!linked.data}
            nativeButton={false}
            render={<a href={githubInstallUrl(githubApp.data.slug, `/${slug}/get-started`)} />}
          >
            Install
          </Button>
        )}
      </TrayRow>
    </Tray>
  );
}
