import type * as React from "react";

import { VisualPane } from "./visual-pane.tsx";

/**
 * A `SplitLayout`'s right half: inset in the sidebar's grey and held in view while the left
 * scrolls, hidden on narrow screens.
 */
export function SplitAside(props: { children: React.ReactNode }) {
  return (
    <div className="sticky top-0 hidden h-svh p-3 lg:block">
      <VisualPane>{props.children}</VisualPane>
    </div>
  );
}
