import { cn } from "cn";

/**
 * A wait of a few seconds whose end isn't known: the bar fills fast, then ever slower, and never
 * reaches the end by itself. With reduced motion it stands half full. The text beside it names the wait.
 */
function FillingBar({ className, ...props }: Omit<React.ComponentProps<"span">, "children">) {
  return (
    <span
      aria-hidden="true"
      data-slot="filling-bar"
      className={cn("block h-1 overflow-hidden rounded-full bg-muted", className)}
      {...props}
    >
      <span className="block size-full origin-left animate-fill rounded-full bg-primary motion-reduce:scale-x-50 motion-reduce:animate-none" />
    </span>
  );
}

export { FillingBar };
