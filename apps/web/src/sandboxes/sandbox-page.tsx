import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  isTransientSandboxState,
  type RepositoryId,
  type SandboxDetails,
  type SandboxHistoryEntry,
  type SandboxId,
  SandboxNotFound,
  fullNameOf,
} from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Badge } from "@sbx/ui/components/badge";
import { Button } from "@sbx/ui/components/button";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Tray, TrayRow, TrayRowDetail, TrayRowText, TrayRowTitle } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { Link } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useConnections } from "../connections/use-connections.ts";
import { Cleanups } from "../dead-letters/cleanups.tsx";
import { useDeadLetters } from "../dead-letters/use-dead-letters.ts";
import { useMembers } from "../people/use-members.ts";
import { useRepositories } from "../repositories/use-repositories.ts";
import { Column } from "../shared/column.tsx";
import { Columns } from "../shared/columns.tsx";
import { CopyButton } from "../shared/copy-button.tsx";
import { Fact } from "../shared/fact.tsx";
import { Facts } from "../shared/facts.tsx";
import { PageHeader } from "../shared/page-header.tsx";
import { PageActions } from "../shared/page-actions.tsx";
import { PageTitle } from "../shared/page-title.tsx";
import { PageTitleBar } from "../shared/page-title-bar.tsx";
import { PageMain } from "../shared/page-main.tsx";
import { relativeTime } from "../shared/relative-time.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { useNow } from "../shared/use-now.ts";
import { ConnectDialog } from "./connect-dialog.tsx";
import { SandboxMenu } from "./sandbox-menu.tsx";
import { SandboxProcesses } from "./sandbox-processes.tsx";
import { SandboxServices } from "./sandbox-services.tsx";
import { sandboxStatusOf } from "./sandbox-status-of.ts";
import { sshCommandOf } from "./ssh-command-of.ts";
import { useSandbox, useSandboxHistory } from "./use-sandbox.ts";
import { useSandboxAccess } from "./use-sandbox-access.ts";
import { useSandboxAction } from "./use-sandbox-action.ts";
import { useSandboxNameOf } from "./use-sandbox-name-of.ts";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * One sandbox, as Render lays out a service: what runs in the wide column (its state, previews,
 * processes), the facts beside it (how to get in, services, activity). One column on a phone.
 */
export function SandboxPage(props: { sandboxId: SandboxId }) {
  const slug = useSlug();
  const sandbox = useSandbox(props.sandboxId);
  const repositories = useRepositories();
  const repository = repositories.data?.find((each) => each.id === sandbox.data?.repositoryId);
  if (sandbox.data !== undefined) {
    return <Loaded sandbox={sandbox.data} repository={repository} />;
  }
  let title: string | undefined;
  let meta: React.ReactNode = <RepositoryLink repositoryId={undefined} repository={repository} />;
  if (sandbox.isError) {
    title = "Sandbox";
    meta = undefined;
  }
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title={title}>{meta}</PageTitle>
          <PageActions />
        </PageTitleBar>
      </PageHeader>
      <PageMain>
        {sandbox.error instanceof SandboxNotFound && (
          <Tray>
            <RowMessage title="This sandbox is gone">
              <Button
                variant="outline"
                nativeButton={false}
                render={<Link to="/$slug/sandboxes" params={{ slug }} />}
              >
                All sandboxes
              </Button>
            </RowMessage>
          </Tray>
        )}
        {sandbox.isError && !(sandbox.error instanceof SandboxNotFound) && (
          <Tray>
            <RowMessage
              alert
              title="Couldn't load this sandbox"
              detail={errorMessage(sandbox.error)}
            >
              <RetryButton onRetry={() => sandbox.refetch()} />
            </RowMessage>
          </Tray>
        )}
        {sandbox.isPending && <Skeleton />}
      </PageMain>
    </>
  );
}

type LinkedRepository = { id: RepositoryId; owner: string; name: string };

/**
 * Its repository, as a link: held in place while the list loads. An agent's sandbox without a
 * repository has none to link; its agent's badge says what it is.
 */
function RepositoryLink(props: {
  repositoryId: RepositoryId | null | undefined;
  repository: LinkedRepository | undefined;
}) {
  const slug = useSlug();
  if (props.repository !== undefined) {
    return (
      <Link
        to="/$slug/repositories/$repositoryId"
        params={{ slug, repositoryId: props.repository.id }}
        className="truncate rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {fullNameOf(props.repository)}
      </Link>
    );
  }
  if (props.repositoryId === null) return null;
  return <span className="sbx-skeleton">acme/storefront</span>;
}

function Skeleton() {
  return (
    <>
      <Columns>
        <Column>
          <Section>
            <SectionHeader title="Status" hideTitle />
            <Tray>
              <SkeletonRows>
                <TrayRowText title="Running" detail="Pauses at 15:40 if unused" />
              </SkeletonRows>
            </Tray>
          </Section>
          {/* The loaded page's other sections, so the details below them on a phone hold still. */}
          <Section>
            <SectionHeader title="Processes and logs" />
            <Tray>
              <SkeletonRows>
                <TrayRowText title="web" detail="Running · started 4 min ago" />
              </SkeletonRows>
            </Tray>
          </Section>
          <Section>
            <SectionHeader title="Activity" />
            <Tray>
              <SkeletonRows>
                <TrayRowText title="You started it" />
              </SkeletonRows>
            </Tray>
          </Section>
        </Column>
        <Column>
          <Section>
            <SectionHeader title="Details" skeleton />
            <Facts skeleton>
              {["Connect", "Started by", "Pauses after", "Runs on"].map((label) => (
                <Fact key={label} label={label} stacked skeleton>
                  sbx ssh fix-checkout
                </Fact>
              ))}
            </Facts>
          </Section>
        </Column>
      </Columns>
    </>
  );
}

function Loaded(props: { sandbox: SandboxDetails; repository: LinkedRepository | undefined }) {
  const { sandbox } = props;
  const access = useSandboxAccess(sandbox);
  const runAction = useSandboxAction(sandbox);
  const deadLetters = useDeadLetters();
  const sandboxNameOf = useSandboxNameOf();
  const [connecting, setConnecting] = useState(false);
  // Only the status line ticks, so a clock on it doesn't render the whole page every second.
  const now = useNow(false);
  const status = sandboxStatusOf(sandbox, now);
  let kindLink: React.ReactElement | undefined;
  if (props.repository !== undefined && sandbox.pullRequestNumber !== null) {
    kindLink = (
      // oxlint-disable-next-line jsx-a11y/anchor-has-content -- a render element: the badge puts its label inside
      <a
        href={`https://github.com/${fullNameOf(props.repository)}/pull/${sandbox.pullRequestNumber}`}
        target="_blank"
        rel="noreferrer"
      />
    );
  }
  // The one thing this state asks for: get in, wake it, or start it again.
  let primary: React.ReactNode = null;
  if (access.letsYouIn && sandbox.actions.includes("pause")) {
    primary = <Button onClick={() => setConnecting(true)}>Connect</Button>;
  }
  if (access.actsOnIt && sandbox.actions.includes("resume")) {
    primary = <BusyButton onAction={() => runAction("resume")}>Wake up</BusyButton>;
  }
  if (access.actsOnIt && status.tone === "danger" && sandbox.actions.includes("restart")) {
    primary = <BusyButton onAction={() => runAction("restart")}>Restart</BusyButton>;
  }
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title={sandboxNameOf(sandbox)}>
            <>
              <RepositoryLink repositoryId={sandbox.repositoryId} repository={props.repository} />
              {access.kind !== null && (
                <Badge variant="secondary" render={kindLink}>
                  {access.kind}
                </Badge>
              )}
            </>
          </PageTitle>
          <PageActions>
            <>
              <SandboxMenu sandbox={sandbox} access={access} />
              {primary}
            </>
          </PageActions>
        </PageTitleBar>
      </PageHeader>
      <PageMain>
        <Columns>
          <Column>
            <Section>
              <SectionHeader title="Status" hideTitle />
              <Tray>
                <StatusLine sandbox={sandbox} />
              </Tray>
            </Section>
            <Cleanups
              deadLetters={(deadLetters.data ?? []).filter(
                (deadLetter) => deadLetter.sandboxId === sandbox.id,
              )}
            />
            <Previews sandbox={sandbox} />
            {/* A plain sandbox runs no app of sbx's: no processes, no services. */}
            {sandbox.repositoryId !== null && (
              <SandboxProcesses sandbox={sandbox} access={access} now={now} />
            )}
            <Activity sandbox={sandbox} now={now} />
          </Column>
          <Column>
            <Details sandbox={sandbox} startedBy={access.startedBy} now={now} />
            {sandbox.repositoryId !== null && (
              <SandboxServices sandboxId={sandbox.id} canChange={access.actsOnIt} />
            )}
          </Column>
        </Columns>
      </PageMain>
      <ConnectDialog sandbox={sandbox} open={connecting} onOpenChange={setConnecting} />
    </>
  );
}

/** Its state and one line under it, which counts while the sandbox changes state. */
function StatusLine(props: { sandbox: SandboxDetails }) {
  const now = useNow(isTransientSandboxState(props.sandbox.state));
  const status = sandboxStatusOf(props.sandbox, now);
  return (
    <TrayRow>
      <TrayRowText className="flex-1">
        <TrayRowTitle>
          <span role="status" className="flex items-center gap-2">
            <StatusDot tone={status.tone} />
            {status.label}
          </span>
        </TrayRowTitle>
        <TrayRowDetail>{status.detail}</TrayRowDetail>
      </TrayRowText>
    </TrayRow>
  );
}

function Previews(props: { sandbox: SandboxDetails }) {
  if (props.sandbox.previews.length === 0) return null;
  return (
    <Section>
      <SectionHeader title="Previews" />
      <Tray>
        {props.sandbox.previews.map((preview) => (
          <TrayRow key={preview.name}>
            <TrayRowText className="flex-1">
              <TrayRowTitle>
                <a
                  href={preview.url}
                  target="_blank"
                  rel="noreferrer"
                  className="ix-link inline-flex max-w-full items-center gap-1.5"
                >
                  <span className="truncate">{preview.url.replace(/^https?:\/\//u, "")}</span>
                  <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0" />
                </a>
              </TrayRowTitle>
              <TrayRowDetail>{`${preview.name} · port ${preview.port}`}</TrayRowDetail>
            </TrayRowText>
            <CopyButton
              value={preview.url}
              onCopied={() => captureAnalyticsEvent("preview url copied")}
            />
          </TrayRow>
        ))}
      </Tray>
    </Section>
  );
}

function Details(props: { sandbox: SandboxDetails; startedBy: string; now: number }) {
  const { sandbox } = props;
  const connections = useConnections();
  const providerName = connections.data?.find(
    (connection) => connection.id === sandbox.connectionId,
  )?.providerName;
  const ssh = sshCommandOf(sandbox);
  return (
    <Section>
      <SectionHeader title="Details" />
      <Facts>
        <Fact label="Connect" stacked copy={ssh}>
          <Text variant="code" render={<code />}>
            {ssh}
          </Text>
        </Fact>
        <Fact label="Started by" stacked>
          {props.startedBy}, {relativeTime(sandbox.createdAt, props.now)}
        </Fact>
        <Fact label="Pauses after" stacked>
          <span className="tabular-nums">{sandbox.idleTimeoutMinutes} min unused</span>
        </Fact>
        {providerName !== undefined && (
          <Fact label="Runs on" stacked>
            {providerName}
          </Fact>
        )}
      </Facts>
    </Section>
  );
}

const EVENT_WORDS: { readonly [Type in SandboxHistoryEntry["type"]]: string } = {
  create: "started it",
  pause: "paused it",
  resume: "woke it up",
  restart: "restarted it",
  delete: "deleted it",
  update_environment: "changed its environment variables",
  provisioned: "got its VM",
  succeeded: "finished",
  failed: "failed",
  provider_missing: "lost its VM",
  application_changed: "saw the app change",
};

/** Who did what to it, newest first, the exact time on hover. */
function Activity(props: { sandbox: SandboxDetails; now: number }) {
  const currentAccount = useCurrentAccount();
  const members = useMembers(currentAccount.data?.currentOrganization.id);
  const history = useSandboxHistory(props.sandbox.id, isTransientSandboxState(props.sandbox.state));
  const whoOf = (sandboxHistoryEntry: SandboxHistoryEntry) => {
    const { actorUserId } = sandboxHistoryEntry;
    if (actorUserId === null) return "sbx";
    if (actorUserId === currentAccount.data?.user.id) return "You";
    return (
      members.data?.members.find((member) => member.userId === actorUserId)?.user.name ?? "Someone"
    );
  };
  const entries = (history.data ?? []).toReversed().slice(0, 6);
  return (
    <Section>
      <SectionHeader title="Activity" />
      <Tray>
        {history.isPending && (
          <SkeletonRows>
            <TrayRowText title="You started it" />
          </SkeletonRows>
        )}
        {history.isError && (
          <RowMessage alert title="Couldn't load its activity">
            <RetryButton onRetry={() => history.refetch()} />
          </RowMessage>
        )}
        {entries.map((entry) => (
          <TrayRow key={entry.revision}>
            <span className="min-w-0 flex-1 truncate">
              <Text variant="title">{whoOf(entry)}</Text>{" "}
              <span className="text-muted-foreground">{EVENT_WORDS[entry.type]}</span>
            </span>
            <time
              dateTime={entry.createdAt.toISOString()}
              title={entry.createdAt.toLocaleString()}
              className="shrink-0 text-muted-foreground tabular-nums"
            >
              {relativeTime(entry.createdAt, props.now)}
            </time>
          </TrayRow>
        ))}
      </Tray>
    </Section>
  );
}
