import { ArrowUpRightIcon } from "lucide-react";

// `topic` names the page for screen readers, so the links under each answer don't all read the same.
export function DocsLink(props: { href: string; topic?: string }) {
  return (
    <a
      href={props.href}
      className="inline-flex items-center gap-1 text-sm text-foreground underline-offset-4 hover:underline"
    >
      Read the docs
      {props.topic && <span className="sr-only">: {props.topic}</span>}
      <ArrowUpRightIcon aria-hidden="true" className="size-3.5" />
    </a>
  );
}
