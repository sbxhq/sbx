import type { RepositoryDetails } from "@sbx/contract";

import { RepositorySessionTypes } from "../agents/repository-session-types.tsx";
import { SetupStatus } from "../onboarding/setup-status.tsx";
import { Columns } from "../shared/columns.tsx";
import { Column } from "../shared/column.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { AgentPrompt } from "./agent-prompt.tsx";
import { RunsOn } from "./runs-on.tsx";

/**
 * A repository before its first sandbox: where it runs and the prompt for your coding agent in the
 * main column, and beside them the same timeline Get started follows, ticking as the agent works.
 */
export function RepositorySetup(props: { repository: RepositoryDetails }) {
  return (
    <Columns>
      <Column>
        <>
          <RunsOn repository={props.repository} />
          <AgentPrompt repository={props.repository} />
          <RepositorySessionTypes repositoryId={props.repository.id} />
        </>
      </Column>
      <Column>
        <Section>
          <SectionHeader title="Progress" />
          <SetupStatus repositoryId={props.repository.id} />
        </Section>
      </Column>
    </Columns>
  );
}
