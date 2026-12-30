import { Text } from "@sbx/ui/components/text";
import type { ReactNode } from "react";

/** One step of creating a team: its title, always in the same place, and what the step holds. */
export function NewTeamColumn(props: { title: string; children: ReactNode }) {
  return (
    <div className="grid w-full max-w-xl gap-8">
      {/* oxlint-disable-next-line jsx-a11y/heading-has-content -- a render element: Text puts the title inside */}
      <Text variant="page-title" render={<h1 />}>
        {props.title}
      </Text>
      {props.children}
    </div>
  );
}
