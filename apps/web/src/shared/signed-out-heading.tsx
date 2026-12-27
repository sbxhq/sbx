import type * as React from "react";

/** The title over a signed-out page's form, and one line under it. */
export function SignedOutHeading(props: { title: string; children?: React.ReactNode }) {
  return (
    <div className="grid gap-1 text-center">
      <h1 className="text-xl font-medium tracking-tight text-foreground">{props.title}</h1>
      {props.children !== undefined && (
        <p className="text-sm text-pretty text-muted-foreground">{props.children}</p>
      )}
    </div>
  );
}
