import { TrayRow } from "@sbx/ui/components/tray";
import type * as React from "react";

/**
 * The foot of a tray: its `TrayFooterText` on the left (an Add, an Undo, why it failed, a note on
 * the whole list), and a form's submit button on the right, 4 px from the tray's edge.
 */
export function TrayFooter(props: { children: React.ReactNode }) {
  return (
    <TrayRow variant="footer" render={<div />}>
      {props.children}
    </TrayRow>
  );
}
