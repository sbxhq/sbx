import type * as React from "react";

/** A sandbox row's second block: its state, the children, over why, which a phone leaves out. */
export function SandboxRowState(props: { detail: string; children: React.ReactNode }) {
  return (
    <span className="grid min-w-0 justify-items-end md:justify-items-start">
      <span className="flex items-center gap-2 text-foreground">{props.children}</span>
      <span className="hidden max-w-full truncate text-muted-foreground md:block">
        {props.detail}
      </span>
    </span>
  );
}
