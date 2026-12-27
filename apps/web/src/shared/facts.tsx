import { Tray } from "@sbx/ui/components/tray";
import type * as React from "react";

/** Facts about one thing in one tray, each a `Fact`. */
export function Facts(props: { children: React.ReactNode; skeleton?: boolean }) {
  return (
    <Tray render={<dl />} aria-busy={props.skeleton === true || undefined}>
      {props.children}
    </Tray>
  );
}
