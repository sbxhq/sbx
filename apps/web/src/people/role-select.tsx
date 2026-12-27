import { OrganizationRole } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import { Text } from "@sbx/ui/components/text";
import * as Schema from "effect/Schema";
import { ChevronDownIcon } from "lucide-react";

import { ROLE_ICONS, ROLE_LABELS } from "./roles.ts";

const isRole = Schema.is(OrganizationRole);

/** A member's role in its own column: a menu for who may change it, a word for everyone else. */
export function RoleSelect(props: {
  name: string;
  role: string;
  roles: ReadonlyArray<OrganizationRole>;
  editable: boolean;
  onChange: (role: OrganizationRole) => void;
}) {
  if (!isRole(props.role)) return <span className="w-32 shrink-0" />;
  const current = props.role;
  if (!props.editable) {
    return <Text className="w-32 shrink-0 px-2.5">{ROLE_LABELS[current]}</Text>;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            className="w-32 shrink-0 justify-between"
            aria-label={`Role of ${props.name}: ${ROLE_LABELS[current]}`}
          />
        }
      >
        {ROLE_LABELS[current]}
        <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(value) => {
            if (isRole(value) && value !== current) props.onChange(value);
          }}
        >
          {props.roles.map((each) => {
            const Icon = ROLE_ICONS[each];
            return (
              <DropdownMenuRadioItem key={each} value={each}>
                <Icon aria-hidden="true" />
                {ROLE_LABELS[each]}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
