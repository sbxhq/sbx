import type { RepositoryId } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";

import { useGitHubApp } from "../account/use-github-app.ts";
import { githubInstallUrl } from "./github-install-url.ts";
import { useRepository } from "./use-repository.ts";

/** A private repository that none of the App's installations reaches: nothing can clone it. */
export function GitHubAccessAlert(props: { readonly repositoryId: RepositoryId }) {
  const repository = useRepository(props.repositoryId);
  const githubApp = useGitHubApp();
  if (repository.data?.private !== true || repository.data.githubInstallationId !== null) {
    return null;
  }
  const { owner, name } = repository.data;
  if (!repository.data.addedWithPushAccess) {
    return (
      <Alert variant="destructive">
        <AlertTitle>
          sbx can&apos;t reach {owner}/{name}
        </AlertTitle>
        <AlertDescription>
          <p>
            It&apos;s private and whoever added it couldn&apos;t push to it, so sbx can&apos;t build
            its template, and git in its sandboxes can&apos;t fetch or push. Someone who can push to
            it removes it and adds it again.
          </p>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertTitle>
        sbx&apos;s GitHub App can&apos;t reach {owner}/{name}
      </AlertTitle>
      <AlertDescription>
        <p>
          It&apos;s private and the App is no longer installed on it, so sbx can&apos;t build its
          template, and git in its sandboxes can&apos;t fetch or push.
        </p>
        {githubApp.data && (
          <p>
            {/* GitHub lists the accounts the App is on: install it, or configure its repositories. */}
            <a href={githubInstallUrl(githubApp.data.slug, `/repositories/${props.repositoryId}`)}>
              Give the App access on GitHub
            </a>
            ; sbx notices on its own.
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}
