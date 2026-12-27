import type * as React from "react";
import { createContext, useId } from "react";

/** The id its `SectionHeader` gives its heading, which names the section. */
export const SectionHeadingId = createContext<string | undefined>(undefined);

/** One part of a page: its `SectionHeader`, then its tray. */
export function Section(props: { children: React.ReactNode }) {
  const id = useId();
  return (
    <SectionHeadingId value={id}>
      <section aria-labelledby={id} className="grid content-start gap-3">
        {props.children}
      </section>
    </SectionHeadingId>
  );
}
