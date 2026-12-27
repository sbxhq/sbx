import { SidebarTrigger } from "@sbx/ui/components/sidebar";
import type * as React from "react";

/** The header's line: on a phone the sidebar's trigger, then the `PageTitle` and `PageActions`. */
export function PageTitleBar(props: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <SidebarTrigger className="mt-1.5 md:hidden" aria-label="Open navigation" />
      {props.children}
    </div>
  );
}
