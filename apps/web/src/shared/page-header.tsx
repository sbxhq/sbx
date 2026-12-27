import type * as React from "react";

/**
 * The page's heading, in the page rather than a bar: the sidebar already says where you are, so
 * its `PageTitleBar` names only this page, with a line under the title saying what it is and its
 * main action on the right. It heads the same centred column as the content, well below the team
 * switcher, so nothing invites comparing the two. A page with parts adds its tabs below the bar.
 */
export function PageHeader(props: { children: React.ReactNode }) {
  return (
    <header className="mx-auto grid w-full max-w-5xl gap-5 px-4 pt-8 md:px-10">
      {props.children}
    </header>
  );
}
