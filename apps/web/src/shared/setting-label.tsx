import { Label } from "@sbx/ui/components/label";
import type * as React from "react";

/** A setting's label, over a short note when it needs one, the children. */
export function SettingLabel(props: {
  label: string;
  htmlFor?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-0.5">
      <Label htmlFor={props.htmlFor}>{props.label}</Label>
      {props.children !== undefined && props.children !== null && (
        <span className="text-sm text-muted-foreground">{props.children}</span>
      )}
    </div>
  );
}
