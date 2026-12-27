import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { CheckIcon } from "lucide-react";

const stepMarkerVariants = cva(
  "grid size-5 shrink-0 place-items-center rounded-full border text-xs tabular-nums",
  {
    variants: {
      state: {
        done: "border-foreground bg-foreground text-background",
        current: "border-primary bg-background text-primary",
        next: "border-muted-foreground/40 bg-background text-muted-foreground",
      },
    },
    defaultVariants: { state: "next" },
  },
);

/** A step's number in a circle, or a check once it is done. */
function StepMarker({
  className,
  state,
  number,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof stepMarkerVariants> & { number: number }) {
  return (
    <span
      aria-hidden="true"
      data-slot="step-marker"
      className={cn(stepMarkerVariants({ state }), className)}
      {...props}
    >
      {state === "done" && <CheckIcon className="size-3" />}
      {state !== "done" && number}
    </span>
  );
}

/** A step in a row of steps that opens it: muted until it is the current one. */
function StepTab({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      data-slot="step-tab"
      className={cn(
        "text-sm text-muted-foreground transition-colors enabled:hover:text-foreground disabled:opacity-50 aria-[current=step]:font-medium aria-[current=step]:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { StepMarker, StepTab };
