import type * as React from "react";

import { SandboxDiagram } from "./sandbox-diagram.tsx";
import { SbxWordmark } from "./sbx-wordmark.tsx";
import { SplitLayout } from "./split-layout.tsx";
import { SplitAside } from "./split-aside.tsx";

/**
 * A page for someone not signed in yet: the form on the left, and on the right, inset in the
 * sidebar's grey, a picture of what sbx does, hidden on narrow screens. While the form loads
 * (`SignedOutLoading`) the wordmark steps aside, so the column appears once, whole, instead of
 * moving when its content lands.
 */
export function SignedOutLayout(props: { children: React.ReactNode }) {
  return (
    <SplitLayout>
      <FormColumn>{props.children}</FormColumn>
      <SplitAside>
        <div className="flex h-full flex-col items-center justify-center gap-12 px-10">
          <p className="max-w-md text-center font-heading text-lg font-medium text-balance text-foreground">
            Give every agent a running app, with its own database, secrets and preview link.
          </p>
          <SandboxDiagram />
        </div>
      </SplitAside>
    </SplitLayout>
  );
}

/** The form, flat on the page, centred in its half. */
function FormColumn(props: { children: React.ReactNode }) {
  return (
    <div className="group/column flex min-h-svh items-center justify-center p-6 md:p-10">
      <div className="grid w-full max-w-sm gap-8">
        <div className="group-has-data-loading/column:hidden [&>a]:mb-0">
          <SbxWordmark />
        </div>
        {props.children}
      </div>
    </div>
  );
}
