import { type RepositoryDetails, type SandboxDetails, fullNameOf } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { PageHeader } from "../shared/page-header.tsx";
import { PageActions } from "../shared/page-actions.tsx";
import { PageTitle } from "../shared/page-title.tsx";
import { PageTitleBar } from "../shared/page-title-bar.tsx";
import { PageMain } from "../shared/page-main.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { NewSandboxDialog } from "./new-sandbox-dialog.tsx";
import { SandboxRows } from "./sandbox-rows.tsx";
import { SandboxSkeletonRows } from "./sandbox-skeleton-rows.tsx";
import { useSandboxes } from "./use-sandboxes.ts";
import { useSlug } from "../organizations/use-slug.ts";

type Group = { repository: RepositoryDetails | undefined; sandboxes: Array<SandboxDetails> };

/** One group per repository, the one with the newest sandbox first. */
const groupsOf = (
  sandboxes: ReadonlyArray<SandboxDetails>,
  repositories: ReadonlyArray<RepositoryDetails>,
) => {
  const groups = new Map<string, Group>();
  const newestFirst = sandboxes.toSorted(
    (first, second) => second.createdAt.getTime() - first.createdAt.getTime(),
  );
  for (const sandbox of newestFirst) {
    // Agents' sandboxes without a repository share one group.
    const groupKey = sandbox.repositoryId ?? "";
    const group = groups.get(groupKey) ?? {
      repository: repositories.find((repository) => repository.id === sandbox.repositoryId),
      sandboxes: [],
    };
    group.sandboxes.push(sandbox);
    groups.set(groupKey, group);
  }
  return [...groups.values()];
};

const nameOf = (group: Group) => {
  if (group.sandboxes[0]?.repositoryId === null) return "Agent sandboxes";
  if (group.repository === undefined) return "";
  return fullNameOf(group.repository);
};

/**
 * Every sandbox in the team, grouped by repository: yours, your agents' and your pull requests'.
 * New sandbox sits in the bar; with none yet, the first row says what comes first.
 */
export function SandboxesPage() {
  const slug = useSlug();
  const sandboxes = useSandboxes();
  const currentAccount = useCurrentAccount();
  const repositories = useRepositories();
  const [creating, setCreating] = useState(false);
  const setUp = (repositories.data ?? []).filter((repository) => repository.recipeSavedAt !== null);
  // Rows sort yours first, so they wait for the account too instead of reordering when it comes.
  const pending =
    sandboxes.isPending || (currentAccount.isPending && (sandboxes.data?.length ?? 0) > 0);
  let groups: Array<Group> = [];
  if (!pending) groups = groupsOf(sandboxes.data ?? [], repositories.data ?? []);
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title="Sandboxes" />
          <PageActions>
            <Button disabled={setUp.length === 0} onClick={() => setCreating(true)}>
              <PlusIcon aria-hidden="true" />
              New sandbox
            </Button>
          </PageActions>
        </PageTitleBar>
      </PageHeader>
      <PageMain>
        {pending && (
          <Section>
            <SectionHeader title="acme/storefront" skeleton />
            <SandboxRows label="Sandboxes" sandboxes={[]}>
              <SandboxSkeletonRows />
            </SandboxRows>
          </Section>
        )}
        {sandboxes.isError && sandboxes.data === undefined && (
          <SandboxRows label="Sandboxes" sandboxes={[]}>
            <RowMessage
              alert
              title="Couldn't load sandboxes"
              detail={errorMessage(sandboxes.error)}
            >
              <RetryButton onRetry={() => sandboxes.refetch()} />
            </RowMessage>
          </SandboxRows>
        )}
        {sandboxes.data?.length === 0 && (
          <SandboxRows label="Sandboxes" sandboxes={[]}>
            <FirstSandbox setUp={setUp.length > 0} />
          </SandboxRows>
        )}
        {groups.map((group) => (
          <Section key={group.sandboxes[0]?.repositoryId ?? "plain"}>
            <SectionHeader title={nameOf(group)}>
              {group.repository !== undefined && (
                <Link
                  to="/$slug/repositories/$repositoryId"
                  params={{ slug, repositoryId: group.repository.id }}
                  className="ix-link text-sm text-muted-foreground"
                >
                  Open repository
                </Link>
              )}
            </SectionHeader>
            <SandboxRows label={`Sandboxes of ${nameOf(group)}`} sandboxes={group.sandboxes} />
          </Section>
        ))}
      </PageMain>
      <NewSandboxDialog open={creating} onOpenChange={setCreating} repositories={setUp} />
    </>
  );
}

/** No sandbox yet: Get started walks through the first one, for who may connect a provider. */
function FirstSandbox(props: { setUp: boolean }) {
  const slug = useSlug();
  const setsUp = useAllows("manageConnections");
  if (props.setUp || !setsUp.allowed) return <RowMessage title="No sandboxes yet" />;
  return (
    <RowMessage title="No sandboxes yet">
      <Button
        variant="outline"
        nativeButton={false}
        render={<Link to="/$slug/get-started" params={{ slug }} />}
      >
        Get started
      </Button>
    </RowMessage>
  );
}
