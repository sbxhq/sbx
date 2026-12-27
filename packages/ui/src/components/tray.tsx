import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

/** A muted tray that holds rows, each its own card-colored block. A list by default. */
function Tray({ className, render, ...props }: useRender.ComponentProps<"ul">) {
  return useRender({
    defaultTagName: "ul",
    props: mergeProps<"ul">(
      { className: cn("grid gap-1 rounded-xl bg-muted p-1 dark:bg-card", className) },
      props,
    ),
    render,
    state: { slot: "tray" },
  });
}

const trayRowVariants = cva(
  "flex items-center gap-3 rounded-[calc(var(--radius-xl)-0.25rem)] bg-card text-sm dark:bg-muted/60",
  {
    variants: {
      variant: {
        default: "min-h-14 px-3 py-2.5",
        // A row whose body is one link, with its menu beside the link, never inside it.
        link: "group/row min-h-14 gap-1 pe-2 transition-colors hover:bg-card/60 dark:hover:bg-muted has-[[data-slot=tray-row-link]:focus-visible]:ring-2 has-[[data-slot=tray-row-link]:focus-visible]:ring-ring/40",
        // A roomier block inside a card: a plan with its price, its usage bars, an offer.
        panel: "grid gap-4 px-3 py-4",
        // Lines stacked in one row: a label over its value, or a count over its bar.
        stacked: "grid gap-1 px-3 py-2.5",
        // A fact: its label in a fixed column beside its value, over it on a phone.
        fact: "grid gap-0.5 px-3 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-center sm:gap-4",
        // A row of inputs, such as a variable's name and value, each with its own border.
        inputs: "grid gap-2 p-2",
        // A row that opens: its link is the header, and what it opens sits under it in the same row.
        expandable:
          "grid gap-0 overflow-hidden p-0 has-[[data-slot=tray-row-link]:focus-visible]:ring-2 has-[[data-slot=tray-row-link]:focus-visible]:ring-ring/40 [&>[data-slot=tray-row-link]]:min-h-14 [&>[data-slot=tray-row-link]]:transition-colors [&>[data-slot=tray-row-link]:hover]:bg-muted/50 dark:[&>[data-slot=tray-row-link]:hover]:bg-muted",
        // A row whose content brings its own padding, such as a code editor under its tabs.
        flush: "grid gap-0 overflow-hidden p-0",
        // A setting: its label on the left, its control in a fixed column on the right.
        field:
          "grid min-h-14 gap-2 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_18rem] sm:items-center sm:gap-6",
        // The row that holds a form's buttons, under its fields.
        footer: "min-h-11 justify-between gap-3 bg-transparent px-1 py-1 dark:bg-transparent",
      },
      skeleton: {
        true: "sbx-skeleton",
        false: "",
      },
      // One of many link rows: the browser lays it out only near the screen, at a link row's height.
      lazy: {
        true: "[contain-intrinsic-size:auto_3.75rem] [content-visibility:auto]",
        false: "",
      },
    },
    defaultVariants: { variant: "default", skeleton: false, lazy: false },
  },
);

function TrayRow({
  className,
  variant = "default",
  skeleton = false,
  lazy = false,
  render,
  ...props
}: useRender.ComponentProps<"li"> & VariantProps<typeof trayRowVariants>) {
  return useRender({
    defaultTagName: "li",
    props: mergeProps<"li">(
      {
        className: cn(trayRowVariants({ variant, skeleton, lazy }), className),
        "aria-busy": skeleton === true ? true : undefined,
      },
      props,
    ),
    render,
    state: { slot: "tray-row", variant },
  });
}

/** The body of a link row: everything but its menu. */
function TrayRowLink({ className, render, ...props }: useRender.ComponentProps<"a">) {
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      {
        className: cn("min-w-0 flex-1 self-stretch px-3 py-2.5 outline-none", className),
      },
      props,
    ),
    render,
    state: { slot: "tray-row-link" },
  });
}

/** The ⋯ of a link row: shown on hover, focus within the row, while open, and always on touch. */
function TrayRowMenuSlot({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="tray-row-menu"
      className={cn(
        "flex shrink-0 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

/** Text to read or copy, set into a row, such as a prompt: mono and wrapped, a shade off the row. */
function TrayRowCode({ className, render, ...props }: useRender.ComponentProps<"pre">) {
  return useRender({
    defaultTagName: "pre",
    props: mergeProps<"pre">(
      {
        className: cn(
          "rounded-lg bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-muted-foreground dark:bg-background/60",
          className,
        ),
      },
      props,
    ),
    render,
    state: { slot: "tray-row-code" },
  });
}

/**
 * Two lines about one thing: what it is, then a detail. Plain text goes in `title` and `detail`;
 * a line with markup in it is a `TrayRowTitle` or `TrayRowDetail` child instead.
 */
function TrayRowText({
  title,
  detail,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"span">, "title"> & {
  title?: string | undefined;
  detail?: string | false | null | undefined;
}) {
  return (
    <span data-slot="tray-row-text" className={cn("grid min-w-0", className)} {...props}>
      {title !== undefined && <TrayRowTitle>{title}</TrayRowTitle>}
      {detail !== undefined && <TrayRowDetail>{detail}</TrayRowDetail>}
      {children}
    </span>
  );
}

/** The first line of a `TrayRowText`: what the row is. */
function TrayRowTitle({
  className,
  mono = false,
  ...props
}: React.ComponentProps<"span"> & {
  /** Set in mono, for a name to type or copy, such as a session type. */
  mono?: boolean;
}) {
  return (
    <span
      data-slot="tray-row-title"
      className={cn("truncate font-medium text-foreground", mono && "font-mono", className)}
      {...props}
    />
  );
}

/** The second line of a `TrayRowText`: a detail about it. */
function TrayRowDetail({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="tray-row-detail"
      className={cn("truncate text-muted-foreground", className)}
      {...props}
    />
  );
}

const trayRowStateVariants = cva("flex shrink-0 items-center gap-2", {
  variants: {
    size: {
      default: "justify-end text-muted-foreground tabular-nums sm:w-32",
      // A control and its ⋯, each in its own colors: the control at the start, so a row without
      // the ⋯ keeps it in line with the rows that have one.
      wide: "justify-between sm:w-44",
    },
  },
  defaultVariants: { size: "default" },
});

/** A fixed-width column at the end of a row, so a ticking clock or a changed word never moves it. */
function TrayRowState({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof trayRowStateVariants>) {
  return (
    <span
      data-slot="tray-row-state"
      className={cn(trayRowStateVariants({ size }), className)}
      {...props}
    />
  );
}

/** A square initial or icon at the start of a row. */
function TrayRowMark({
  className,
  shape = "square",
  dashed = false,
  ...props
}: React.ComponentProps<"span"> & { shape?: "square" | "round"; dashed?: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-slot="tray-row-mark"
      className={cn(
        "grid size-8 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-sm font-medium text-foreground [&_svg]:size-4 [&_svg]:text-muted-foreground [&>img]:size-full [&>img]:rounded-[inherit] [&>img]:outline [&>img]:-outline-offset-1 [&>img]:outline-border",
        shape === "round" && "rounded-full",
        dashed && "border border-dashed border-border bg-transparent text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowCode,
  TrayRowLink,
  TrayRowMark,
  TrayRowMenuSlot,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
};
