import type * as React from "react";

/**
 * Two halves: the page on the left, and on the right its `SplitAside`, a picture of it, hidden on
 * narrow screens.
 */
export function SplitLayout(props: { children: React.ReactNode }) {
  return <main className="grid min-h-svh w-full lg:grid-cols-2">{props.children}</main>;
}
