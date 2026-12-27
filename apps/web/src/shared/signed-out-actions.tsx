import type * as React from "react";

/** The way on from a `SignedOutMessage`: its buttons, one over another. */
export function SignedOutActions(props: { children: React.ReactNode }) {
  return <div className="grid gap-2">{props.children}</div>;
}
