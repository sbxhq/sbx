import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cn } from "cn";

/**
 * The plain strip at the top of the sidebar that opens a menu: where you are. It reads as part of
 * the sidebar until hovered, focused or open.
 */
function StripButton({ className, children, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      data-slot="strip-button"
      className={cn(
        "group/strip flex w-full cursor-pointer items-center rounded-[calc(var(--radius-md)+0.25rem)] p-1 text-left text-foreground outline-none select-none hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring aria-expanded:bg-sidebar-accent",
        className,
      )}
      {...props}
    >
      <span className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-1.5">{children}</span>
    </button>
  );
}

/** A small card in the sidebar, such as an invitation or the plan's usage: raised in light, flat in dark. */
function StripCard({ className, render, ...props }: useRender.ComponentProps<"div">) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(
          "grid gap-2 rounded-lg bg-card p-2.5 text-sm shadow-xs ring-1 ring-border dark:bg-muted dark:shadow-none dark:ring-0",
          className,
        ),
      },
      props,
    ),
    render,
    state: { slot: "strip-card" },
  });
}

const segmenter = new Intl.Segmenter();

/** The first character as a person sees it, so an emoji stays whole instead of half a pair. */
function firstCharacter(name: string) {
  for (const { segment } of segmenter.segment(name.trim())) return segment;
  return "";
}

/** A square or round initial, for a team or a person. */
function Initial({
  name,
  shape = "square",
  dashed = false,
  className,
  ...props
}: Omit<React.ComponentProps<"span">, "children"> & {
  name: string;
  shape?: "square" | "round";
  /** Someone who isn't here yet, such as an invitation. */
  dashed?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="initial"
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-md bg-foreground text-xs font-medium text-background",
        shape === "round" && "size-7 rounded-full text-sm",
        dashed && "border border-dashed border-border bg-transparent text-muted-foreground",
        className,
      )}
      {...props}
    >
      {firstCharacter(name).toUpperCase()}
    </span>
  );
}

export { Initial, StripButton, StripCard };
