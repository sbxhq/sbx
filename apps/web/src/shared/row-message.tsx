import { TrayRow, TrayRowText } from "@sbx/ui/components/tray";
import type * as React from "react";

/**
 * A row that stands where rows will be: an empty list's first row, or why a list didn't load, and
 * the action it leads to, the children. It takes the first row's place, so the list's first rows
 * land where it was.
 */
export function RowMessage(props: {
  title: string;
  detail?: string;
  alert?: boolean;
  children?: React.ReactNode;
}) {
  let role: "alert" | undefined;
  if (props.alert === true) role = "alert";
  return (
    <TrayRow role={role} className="flex-wrap">
      <TrayRowText title={props.title} detail={props.detail} className="min-w-48 flex-1" />
      {props.children}
    </TrayRow>
  );
}
