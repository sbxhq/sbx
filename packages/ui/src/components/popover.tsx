import * as React from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

// Grows out of a round trigger in its bottom-right corner (a `bubble` button) and closes back into
// it: the popup covers the trigger, starts clipped to its circle and opens to its own box. On
// close it stays opaque while it shrinks and fades only once it is the trigger's size, as the
// trigger fades back in (the `bubble` button's opacity has the same delay and duration). Its
// edge is an inset ring and, once open, the clip reaches past its box, so neither cuts it off.
const GROW_FROM_CORNER =
  "p-4 shadow-lg ring-0 inset-ring inset-ring-foreground/10 [clip-path:inset(-1.5rem_round_calc(var(--radius-lg)+1.5rem))] [transition:clip-path_320ms_var(--ease-out),opacity_120ms_linear] data-starting-style:[clip-path:inset(calc(100%-2.75rem)_0_0_calc(100%-2.75rem)_round_1.375rem)] data-starting-style:opacity-0 data-ending-style:[clip-path:inset(calc(100%-2.75rem)_0_0_calc(100%-2.75rem)_round_1.375rem)] data-ending-style:opacity-0 data-ending-style:[transition:clip-path_200ms_var(--ease-out),opacity_80ms_linear_100ms] motion-reduce:[clip-path:none] motion-reduce:[transition:opacity_150ms_linear]";

const ZOOM =
  "origin-(--transform-origin) duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";

// A phone's keyboard shrinks only the visual viewport, so a trigger fixed to the bottom of the page
// ends up behind it. The popup is placed as if its trigger sat just above the keyboard; it is
// placed again whenever the visual viewport resizes or scrolls.
const aboveKeyboard = (trigger: HTMLElement) => ({
  contextElement: trigger,
  getBoundingClientRect: () => {
    const box = trigger.getBoundingClientRect();
    const viewport = window.visualViewport;
    if (viewport === null) return box;
    const lowestBottom = viewport.offsetTop + viewport.height - 8;
    return new DOMRect(box.x, Math.min(box.y, lowestBottom - box.height), box.width, box.height);
  },
});

const popoverSizes = {
  default: "w-72",
  lg: "w-96",
};

function PopoverContent({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 8,
  size = "default",
  growFromCorner,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<PopoverPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset"> & {
    size?: keyof typeof popoverSizes;
    /** The `bubble` button it grows out of. */
    growFromCorner?: React.RefObject<HTMLElement | null>;
  }) {
  let anchor: PopoverPrimitive.Positioner.Props["anchor"];
  if (growFromCorner) {
    anchor = () => growFromCorner.current && aboveKeyboard(growFromCorner.current);
    side = "top";
    align = "end";
    sideOffset = -44;
  }
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner
        anchor={anchor}
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PopoverPrimitive.Popup
          data-slot="popover-content"
          className={cn(
            // Scrolls once its content outgrows the space beside its trigger.
            "z-50 flex max-h-(--available-height) flex-col gap-2.5 overflow-y-auto rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden",
            growFromCorner ? GROW_FROM_CORNER : ZOOM,
            popoverSizes[size],
            className,
          )}
          {...props}
        />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  );
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  );
}

function PopoverDescription({ className, ...props }: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger };
