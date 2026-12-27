import { TrayRow } from "@sbx/ui/components/tray";
import type * as React from "react";

import { CopyButton } from "./copy-button.tsx";

/**
 * One fact: its label beside its value, or over it in a narrow column (`stacked`). What you'd paste
 * (`copy`) copies in place, beside the value.
 */
export function Fact(props: {
  label: string;
  children: React.ReactNode;
  copy?: string;
  stacked?: boolean;
  skeleton?: boolean;
}) {
  let variant: "fact" | "stacked" = "fact";
  if (props.stacked === true) variant = "stacked";
  return (
    <TrayRow render={<div />} variant={variant} skeleton={props.skeleton === true}>
      <dt className="text-muted-foreground">{props.label}</dt>
      <dd
        className="flex min-w-0 items-center gap-2 text-foreground data-[action=true]:min-h-8"
        data-action={props.copy !== undefined}
      >
        <span className="min-w-0 flex-1 truncate">{props.children}</span>
        {props.copy !== undefined && <CopyButton value={props.copy} size="sm" />}
      </dd>
    </TrayRow>
  );
}
