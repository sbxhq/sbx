import { TrayRow } from "@sbx/ui/components/tray";
import type * as React from "react";

/**
 * One setting in a settings tray: its `SettingLabel` on the left, and its `SettingControl` in a
 * fixed column on the right, so every control in the tray lines up.
 */
export function SettingRow(props: { children: React.ReactNode }) {
  return (
    <TrayRow variant="field" render={<div />}>
      {props.children}
    </TrayRow>
  );
}
