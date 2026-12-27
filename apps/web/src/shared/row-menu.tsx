import { Button } from "@sbx/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import { EllipsisIcon } from "lucide-react";
import type * as React from "react";

/**
 * The ⋯ beside a row: its actions, each with an icon, and Delete last, after a separator. It opens
 * at the trigger's end edge, as wide as its widest item.
 */
export function RowMenu(props: {
  label: string;
  tabIndex?: number | undefined;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            tabIndex={props.tabIndex}
            aria-label={`Actions for ${props.label}`}
          />
        }
      >
        <EllipsisIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{props.children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
