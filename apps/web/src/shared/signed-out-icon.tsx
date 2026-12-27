import type * as React from "react";

/** A `SignedOutMessage`'s icon, the children, centred over its heading. */
export function SignedOutIcon(props: { children: React.ReactNode }) {
  return (
    <span aria-hidden="true" className="mx-auto text-muted-foreground [&_svg]:size-6">
      {props.children}
    </span>
  );
}
