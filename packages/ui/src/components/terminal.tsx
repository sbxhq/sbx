import * as React from "react";
import { cn } from "cn";

/** A terminal's screen: dark in either theme, in its own rounded block. */
function Terminal({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="terminal"
      className={cn("dark overflow-hidden rounded-lg bg-background text-foreground", className)}
      {...props}
    />
  );
}

export { Terminal };
