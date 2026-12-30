import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { type RepositoryDetails, fullNameOf } from "@sbx/contract";
import { Tray, TrayRow, TrayRowCode } from "@sbx/ui/components/tray";
import { Link, useRouteContext } from "@tanstack/react-router";
import type * as React from "react";

import { CopyButton } from "../shared/copy-button.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { setupPromptOf } from "./setup-prompt-of.ts";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * The prompt for the person's coding agent; every agent takes the same one. What follows the
 * prompt, such as Continue on Get started, comes as `children`.
 */
export function AgentPrompt(props: { repository: RepositoryDetails; children?: React.ReactNode }) {
  const slug = useSlug();
  const { session } = useRouteContext({ from: "/_signed-in" });
  const prompt = setupPromptOf(
    fullNameOf(props.repository),
    window.location.origin,
    session.user.email,
  );
  return (
    <Section>
      <SectionHeader title="Prompt for your agent">
        <Link
          to="/$slug/repositories/$repositoryId"
          params={{ slug, repositoryId: props.repository.id }}
          search={{ tab: "recipe" }}
          className="ix-link text-sm text-muted-foreground"
        >
          Write it by hand
        </Link>
      </SectionHeader>
      <Tray render={<div />}>
        <TrayRow render={<div />} variant="panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-muted-foreground">Paste into your agent.</span>
            <CopyButton
              value={prompt}
              label="Copy prompt"
              onCopied={() => captureAnalyticsEvent("agent prompt copied")}
            />
          </div>
          <TrayRowCode className="max-h-64 overflow-auto">{prompt}</TrayRowCode>
          {props.children}
        </TrayRow>
      </Tray>
    </Section>
  );
}
