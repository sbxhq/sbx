import { Button } from "@sbx/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import { EllipsisIcon } from "lucide-react";
import type { ReactNode } from "react";

export function RowActions(props: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label={props.label} />}
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        {props.children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
