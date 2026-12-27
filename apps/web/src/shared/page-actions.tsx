import type * as React from "react";

import { BackgroundSpinner } from "./background-spinner.tsx";

/** The page's main actions, the children, on the right of its title, after a spinner while it reads. */
export function PageActions(props: { children?: React.ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2">
      <BackgroundSpinner />
      {props.children}
    </div>
  );
}
