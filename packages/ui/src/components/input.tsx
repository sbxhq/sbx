import * as React from "react";
import { Input as InputPrimitive } from "@base-ui/react/input";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const inputVariants = cva(
  "h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
  {
    variants: {
      variant: {
        default: "",
        // Borderless until hovered or focused, for fields that sit in a list as its text.
        bare: "border-transparent bg-transparent shadow-none hover:border-input focus-visible:border-ring dark:bg-transparent",
        // A short code to type: large, spaced monospace.
        code: "font-mono text-xl tracking-[0.3em]",
      },
      mono: {
        true: "font-mono",
        false: "",
      },
    },
    defaultVariants: { variant: "default", mono: false },
  },
);

function Input({
  className,
  type,
  variant = "default",
  mono = false,
  ...props
}: React.ComponentProps<"input"> & VariantProps<typeof inputVariants>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(inputVariants({ variant, mono }), className)}
      {...props}
    />
  );
}

export { Input };
