import { Badge } from "@sbx/ui/components/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@sbx/ui/components/sidebar";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, UserIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { CreateTeamDialog } from "./create-team-dialog.tsx";

function OrganizationIcon({ personal }: { personal: boolean }) {
  if (personal) return <UserIcon />;
  return <UsersIcon />;
}

export function TeamSwitcher() {
  const { isMobile } = useSidebar();
  const queryClient = useQueryClient();
  const currentAccount = useCurrentAccount();
  const [creatingTeam, setCreatingTeam] = useState(false);
  const switchOrganization = useMutation({
    mutationFn: (organizationId: string) =>
      authCall(authClient.organization.setActive({ organizationId })),
    // Every cached list belongs to the organization left; reset, not refetched behind it, so none
    // of its data shows under the new one.
    onSuccess: () => queryClient.resetQueries(),
    onError: (error) => toast.error(`Could not switch: ${errorMessage(error)}`),
  });

  if (currentAccount.data === undefined) return null;
  const { currentOrganization, organizations } = currentAccount.data;
  let menuSide: "bottom" | "right" = "right";
  if (isMobile) menuSide = "bottom";
  let kind = "Team";
  if (currentOrganization.personal) kind = "Personal";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<SidebarMenuButton size="lg" disabled={switchOrganization.isPending} />}
          >
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
              <OrganizationIcon personal={currentOrganization.personal} />
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{currentOrganization.name}</span>
              <span className="truncate text-xs">{kind}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-fit" align="start" side={menuSide} sideOffset={4}>
            <DropdownMenuGroup>
              <DropdownMenuLabel>Organizations</DropdownMenuLabel>
              {organizations.map((membership) => (
                <DropdownMenuItem
                  key={membership.id}
                  onClick={() => {
                    if (membership.id === currentOrganization.id) return;
                    switchOrganization.mutate(membership.id);
                  }}
                >
                  <div className="flex size-6 items-center justify-center rounded-md border">
                    <OrganizationIcon personal={membership.personal} />
                  </div>
                  {membership.name}
                  {membership.personal && <Badge variant="secondary">Personal</Badge>}
                  {membership.id === currentOrganization.id && <CheckIcon className="ml-auto" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => setCreatingTeam(true)}>
                <div className="flex size-6 items-center justify-center rounded-md border">
                  <PlusIcon />
                </div>
                Create team
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <CreateTeamDialog open={creatingTeam} onOpenChange={setCreatingTeam} />
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
