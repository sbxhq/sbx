import { Link, type LinkProps } from "@tanstack/react-router";

export type PageTab = { label: string; link: LinkProps; current: boolean };

/**
 * A page's parts, as pills under its heading, like the sidebar's items: each is its own address, and hovering one
 * reads it ahead. While the page is still unknown its labels hold their place.
 */
export function PageTabs(props: {
  label: string;
  tabs: ReadonlyArray<PageTab>;
  pending?: boolean;
}) {
  return (
    <nav aria-label={props.label} className="-ms-2.5 flex gap-1 overflow-x-auto">
      {props.tabs.map((tab) => (
        <Link
          key={tab.label}
          {...tab.link}
          aria-current={tab.current && "page"}
          data-pending={props.pending === true}
          className="flex h-8 shrink-0 items-center rounded-md px-2.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[current=page]:bg-muted aria-[current=page]:text-foreground data-[pending=true]:pointer-events-none"
        >
          <TabLabel label={tab.label} pending={props.pending === true} />
        </Link>
      ))}
    </nav>
  );
}

function TabLabel(props: { label: string; pending: boolean }) {
  if (props.pending) return <span className="sbx-skeleton">{props.label}</span>;
  return props.label;
}
