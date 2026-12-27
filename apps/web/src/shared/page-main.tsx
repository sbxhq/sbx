import type * as React from "react";

/** A page's content under its heading: the same centred column and left edge on every page. */
export function PageMain(props: { children: React.ReactNode }) {
  return (
    <main className="mx-auto grid w-full max-w-5xl content-start gap-8 px-4 pt-8 pb-16 md:px-10">
      {props.children}
    </main>
  );
}
