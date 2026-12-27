import * as React from "react";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const textVariants = cva("", {
  variants: {
    variant: {
      // What a block is about: a name, a plan, a step.
      title: "font-medium text-foreground",
      // A lighter part beside a title, such as "(you)" or a count.
      aside: "font-normal text-muted-foreground",
      // A small line under a title.
      detail: "text-xs text-muted-foreground",
      // A sentence that explains, under a form or beside a control.
      note: "font-sans text-sm text-muted-foreground",
      // What went wrong, in a line kept for it so nothing moves when it appears.
      error: "min-h-5 text-sm text-destructive",
      // A command, an id or a log line.
      code: "font-mono text-xs",
      // A value shown only as dots.
      secret: "tracking-widest text-muted-foreground",
      // A page's own title.
      "page-title": "text-3xl font-medium tracking-tight text-foreground",
    },
    size: {
      inherit: "",
      sm: "text-sm",
    },
    tone: {
      default: "",
      // Not reached yet: a step ahead, an option that waits.
      muted: "text-muted-foreground",
    },
  },
  defaultVariants: { variant: "note", size: "inherit", tone: "default" },
});

/** A piece of text in one of the app's text styles. A span unless rendered as another element. */
function Text({
  className,
  variant = "note",
  size = "inherit",
  tone = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof textVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      { className: cn(textVariants({ variant, size, tone }), className) },
      props,
    ),
    render,
    state: { slot: "text", variant },
  });
}

/** A code to compare with another screen, such as a device code: large, spaced, on a muted block. */
function DisplayCode({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="display-code"
      className={cn(
        "rounded-md bg-muted py-3 text-center font-mono text-xl tracking-widest text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { DisplayCode, Text };
