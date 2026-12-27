import type * as React from "react";

/**
 * A main `Column` with a narrower aside `Column`, as Stripe lays out a detail; one column on a
 * phone.
 */
export function Columns(props: { children: React.ReactNode }) {
  return <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">{props.children}</div>;
}
