import type * as React from "react";

/** One of `Columns`' two columns: its sections, one under another. */
export function Column(props: { children: React.ReactNode }) {
  return <div className="grid content-start gap-8">{props.children}</div>;
}
