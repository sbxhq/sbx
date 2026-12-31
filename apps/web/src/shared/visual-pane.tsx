import type * as React from "react";

/** The sidebar's grey a picture beside a form sits on, which its children size themselves to. */
export function VisualPane(props: { children: React.ReactNode }) {
  return (
    <div className="@container h-full overflow-hidden rounded-2xl bg-sidebar">{props.children}</div>
  );
}
