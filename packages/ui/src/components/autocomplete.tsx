"use client";

import type * as React from "react";
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react";
import { cn } from "cn";

import { InputGroup, InputGroupInput } from "@sbx/ui/components/input-group";

// shadcn has no autocomplete; this one takes its combobox's look, for an input whose text is the
// value and whose list only suggests.
const Autocomplete = AutocompletePrimitive.Root;

function AutocompleteInput({
  className,
  children,
  disabled = false,
  ...props
}: AutocompletePrimitive.Input.Props) {
  return (
    // Its group, not the input, so the popup lines up with the field's edges.
    <AutocompletePrimitive.InputGroup render={<InputGroup className={cn("w-auto", className)} />}>
      <AutocompletePrimitive.Input render={<InputGroupInput disabled={disabled} />} {...props} />
      {children}
    </AutocompletePrimitive.InputGroup>
  );
}

function AutocompleteContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  container,
  ...props
}: AutocompletePrimitive.Popup.Props &
  Pick<AutocompletePrimitive.Positioner.Props, "side" | "align" | "sideOffset" | "alignOffset"> &
  Pick<AutocompletePrimitive.Portal.Props, "container">) {
  return (
    <AutocompletePrimitive.Portal container={container}>
      <AutocompletePrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        className="isolate z-50"
      >
        <AutocompletePrimitive.Popup
          data-slot="autocomplete-content"
          className={cn(
            "group/autocomplete-content relative max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 dark:bg-popover data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            className,
          )}
          {...props}
        />
      </AutocompletePrimitive.Positioner>
    </AutocompletePrimitive.Portal>
  );
}

function AutocompleteList({
  className,
  variant = "popup",
  ...props
}: AutocompletePrimitive.List.Props & {
  /** `panel` stays in the page under its input (`inline` on the root), and sits in an `AutocompletePanel`. */
  variant?: "popup" | "panel";
}) {
  return (
    <AutocompletePrimitive.List
      data-slot="autocomplete-list"
      className={cn(
        "scroll-py-1 p-1 data-empty:p-0",
        variant === "popup" &&
          "no-scrollbar max-h-[min(--spacing(72),var(--available-height))] overflow-y-auto overscroll-contain",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Holds a `panel` list: always the same height, so results never move what is around it, and half a
 * row more than eight, so it shows that it scrolls.
 */
function AutocompletePanel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="autocomplete-panel"
      className={cn(
        "h-86 max-h-[50dvh] scroll-py-1 overflow-y-auto overscroll-contain rounded-lg border border-border",
        className,
      )}
      {...props}
    />
  );
}

function AutocompleteItem({
  className,
  size = "default",
  ...props
}: AutocompletePrimitive.Item.Props & {
  /** `lg` is a row of a `panel` list, with room for a detail at its end. */
  size?: "default" | "lg";
}) {
  return (
    <AutocompletePrimitive.Item
      data-slot="autocomplete-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-1.5 rounded-[calc(var(--radius-lg)-0.25rem)] px-1.5 py-1 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        size === "lg" && "group/autocomplete-item h-10 gap-3 px-2.5",
        className,
      )}
      {...props}
    />
  );
}

function AutocompleteEmpty({ className, ...props }: AutocompletePrimitive.Empty.Props) {
  return (
    <AutocompletePrimitive.Empty
      data-slot="autocomplete-empty"
      className={cn(
        "hidden w-full justify-center py-2 text-center text-sm text-muted-foreground group-data-empty/autocomplete-content:flex",
        className,
      )}
      {...props}
    />
  );
}

export {
  Autocomplete,
  AutocompleteInput,
  AutocompleteContent,
  AutocompleteList,
  AutocompletePanel,
  AutocompleteItem,
  AutocompleteEmpty,
};
