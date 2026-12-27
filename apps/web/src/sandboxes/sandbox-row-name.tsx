import { Text } from "@sbx/ui/components/text";
import type * as React from "react";

/** A sandbox row's first block: which sandbox, the children, over who started it. */
export function SandboxRowName(props: { startedBy: string; children: React.ReactNode }) {
  return (
    <span className="grid min-w-0">
      <Text variant="title" className="flex min-w-0 items-center gap-2">
        {props.children}
      </Text>
      <span className="truncate text-muted-foreground">{props.startedBy}</span>
    </span>
  );
}
