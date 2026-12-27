import type * as React from "react";

/**
 * The page's title, and under it a line about the page, the children. A title still loading holds
 * its place.
 */
export function PageTitle(props: { title: string | undefined; children?: React.ReactNode }) {
  return (
    <div className="grid min-w-0 flex-1">
      <Heading title={props.title} />
      {props.children !== undefined && (
        <div className="flex min-h-5 min-w-0 items-center gap-2 text-sm text-muted-foreground">
          {props.children}
        </div>
      )}
    </div>
  );
}

function Heading(props: { title: string | undefined }) {
  if (props.title === undefined) {
    return (
      <h1 className="sbx-skeleton flex h-10 items-center text-3xl font-medium tracking-tight">
        <span>Loading the page</span>
      </h1>
    );
  }
  return (
    <h1 className="flex h-10 min-w-0 items-center text-3xl font-medium tracking-tight text-foreground">
      <span className="truncate">{props.title}</span>
    </h1>
  );
}
