import { TrayRow } from "@sbx/ui/components/tray";
import type * as React from "react";

/**
 * A first visit's rows: the real row's content with its text hidden, so a loaded row lands at the
 * same height. As many as the page already knows of, else one.
 */
export function SkeletonRows(props: { count?: number | undefined; children: React.ReactNode }) {
  const count = Math.max(1, props.count ?? 1);
  return (
    <>
      {Array.from({ length: count }, (_, position) => (
        <TrayRow key={position} skeleton>
          {position === 0 && <span className="sr-only">Loading</span>}
          <div aria-hidden="true" className="flex min-w-0 flex-1 items-center gap-3">
            {props.children}
          </div>
        </TrayRow>
      ))}
    </>
  );
}
