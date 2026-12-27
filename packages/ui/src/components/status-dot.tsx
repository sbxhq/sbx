import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const statusDotVariants = cva("inline-block size-2 shrink-0 rounded-full", {
  variants: {
    tone: {
      success: "bg-success",
      // Something is on its way: it pulses until it gets there.
      progress: "sbx-pulse bg-warning",
      warning: "bg-warning",
      idle: "bg-muted-foreground",
      danger: "bg-destructive",
    },
  },
  defaultVariants: { tone: "idle" },
});

function StatusDot({
  className,
  tone,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof statusDotVariants>) {
  return (
    <span
      aria-hidden="true"
      data-slot="status-dot"
      className={cn(statusDotVariants({ tone }), className)}
      {...props}
    />
  );
}

export { StatusDot };
