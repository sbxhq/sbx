import type { DeadLetterDetails } from "@sbx/contract";
import { Tray } from "@sbx/ui/components/tray";

import { useAllows } from "../account/use-allows.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { CleanupRow } from "./cleanup-row.tsx";

/**
 * What sbx couldn't clean up, where it happened: on its sandbox, or on its provider's or service's
 * row once the sandbox is gone. Nothing while there is none.
 */
export function Cleanups(props: { deadLetters: ReadonlyArray<DeadLetterDetails> }) {
  const manage = useAllows("manageDeadLetters");
  if (props.deadLetters.length === 0) return null;
  return (
    <Section>
      <SectionHeader title="Couldn't clean up" />
      <Tray>
        {props.deadLetters.map((deadLetter) => (
          <CleanupRow key={deadLetter.id} deadLetter={deadLetter} canManage={manage.allowed} />
        ))}
      </Tray>
    </Section>
  );
}
