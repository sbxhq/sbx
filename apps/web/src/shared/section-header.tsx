import type * as React from "react";
import { use } from "react";

import { SectionHeadingId } from "./section.tsx";

/**
 * A section's small heading with its actions, the children, on the same line. A section its page
 * already names keeps the heading for screen readers only, and the line only for its actions.
 */
export function SectionHeader(props: {
  title: string;
  hideTitle?: boolean;
  skeleton?: boolean;
  children?: React.ReactNode;
}) {
  const id = use(SectionHeadingId);
  const headingShown = props.hideTitle !== true || props.children !== undefined;
  return (
    <div
      className="flex min-h-8 items-center justify-between gap-3 data-[shown=false]:hidden"
      data-shown={headingShown}
    >
      <h2
        id={id}
        className="text-sm font-medium text-foreground data-[hidden=true]:sr-only"
        data-hidden={props.hideTitle === true}
      >
        {props.skeleton !== true && props.title}
        {props.skeleton === true && (
          <span className="sbx-skeleton">
            <span>{props.title}</span>
          </span>
        )}
      </h2>
      {props.children}
    </div>
  );
}
