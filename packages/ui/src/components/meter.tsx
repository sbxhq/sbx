import { cn } from "cn";

/** How much of a limit is used, as a thin bar; full turns it the warning color. */
function Meter({
  value,
  max,
  track = "muted",
  warnWhenFull = true,
  className,
  ...props
}: Omit<React.ComponentProps<"span">, "children"> & {
  value: number;
  max: number;
  /** The track's color: muted on a card, card on a muted surface, strip in a sidebar strip. */
  track?: "muted" | "card" | "strip";
  /** Full is a warning unless it's what was paid for, like seats. */
  warnWhenFull?: boolean;
}) {
  const share = Math.min(100, (value / Math.max(max, 1)) * 100);
  return (
    <span
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      data-slot="meter"
      className={cn(
        "block h-1.5 overflow-hidden rounded-full bg-muted",
        track === "card" && "bg-card",
        track === "strip" && "dark:bg-card",
        className,
      )}
      {...props}
    >
      <span
        className={cn(
          "block h-full rounded-full bg-foreground transition-[width] duration-300 ease-out",
          warnWhenFull && value >= max && "bg-warning",
        )}
        style={{ width: `${share}%` }}
      />
    </span>
  );
}

export { Meter };
