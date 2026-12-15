import type { ProviderDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import { ChevronDownIcon, PlusIcon, RotateCwIcon } from "lucide-react";

import { useConnections } from "./use-connections.ts";
import { useProviders } from "./use-providers.ts";

/**
 * The dialog lives in the section, not here: adding the first connection swaps this menu for
 * another instance above the table.
 */
export function AddConnectionMenu(props: { readonly onPick: (provider: ProviderDetails) => void }) {
  const providers = useProviders();
  const organizationConnections = useConnections();
  const addedProviders = new Set(
    (organizationConnections.data ?? []).map(
      (organizationConnection) => organizationConnection.providerId,
    ),
  );
  const addableProviders = (providers.data ?? []).filter(
    (provider) => !addedProviders.has(provider.id),
  );

  if (providers.isError) {
    return (
      <Button variant="outline" onClick={() => void providers.refetch()}>
        <RotateCwIcon />
        Couldn't load providers; retry
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button disabled={addableProviders.length === 0} />}>
        <PlusIcon />
        Add connection
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Provider</DropdownMenuLabel>
          {addableProviders.map((provider) => (
            <DropdownMenuItem key={provider.id} onClick={() => props.onPick(provider)}>
              {provider.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
