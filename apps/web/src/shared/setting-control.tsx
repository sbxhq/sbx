import type * as React from "react";

/** A setting's control, in its row's fixed column on the right. */
export function SettingControl(props: { children: React.ReactNode }) {
  return <div className="flex min-w-0 items-center justify-end gap-2">{props.children}</div>;
}
