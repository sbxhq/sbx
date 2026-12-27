import type * as React from "react";

/** What a `TrayFooter` holds on its left, in the footer's muted text. */
export function TrayFooterText(props: { children?: React.ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3 ps-2 text-sm text-muted-foreground">
      {props.children}
    </span>
  );
}
