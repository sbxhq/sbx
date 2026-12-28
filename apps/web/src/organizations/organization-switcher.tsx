import { PLAN_NAMES } from "@sbx/contract";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import { ScrollArea } from "@sbx/ui/components/scroll-area";
import { Initial, StripButton } from "@sbx/ui/components/strip";
import { Text } from "@sbx/ui/components/text";
import { Badge } from "@sbx/ui/components/badge";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useInvitationsToMe } from "../invitations/use-invitations-to-me.ts";
import { CreateTeamDialog } from "./create-team-dialog.tsx";

/**
 * Where you are, at the top of the sidebar: your personal account or a team, with its plan, and a
 * count of the teams that invited you. Its menu lists where you can go, once there is more than your
 * own account, and creating a team. Switching opens the other one's address, which drops
 * everything cached for the one you left (`openOrganization`).
 */
export function OrganizationSwitcher() {
  const navigate = useNavigate();
  const currentAccount = useCurrentAccount();
  const invitations = useInvitationsToMe();
  const [creatingTeam, setCreatingTeam] = useState(false);
  const switchOrganization = useMutation({
    mutationFn: (slug: string) => navigate({ to: "/$slug", params: { slug } }),
    onError: (error) => toast.error(`Couldn't switch: ${errorMessage(error)}`),
  });
  const current = currentAccount.data?.currentOrganization;
  const organizations = currentAccount.data?.organizations ?? [];
  const invited = invitations.data?.length ?? 0;
  let label = `${current?.name ?? "Your account"}. Switch team`;
  if (invited > 0) label = `${label}. ${invited} invited you`;
  const organizationItem = (organization: (typeof organizations)[number]) => (
    <DropdownMenuItem
      key={organization.id}
      disabled={switchOrganization.isPending}
      onClick={() => {
        if (organization.id !== current?.id) switchOrganization.mutate(organization.slug);
      }}
    >
      <Initial name={organization.name} />
      <span className="flex-1 truncate" title={organization.name}>
        {organization.name}
      </span>
      <Text variant="detail">{PLAN_NAMES[organization.plan]}</Text>
      <CheckIcon
        aria-hidden="true"
        className="data-[current=false]:invisible"
        data-current={organization.id === current?.id}
      />
    </DropdownMenuItem>
  );
  const teams = organizations.filter((organization) => !organization.personal);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<StripButton aria-label={label} />}>
          <Initial name={current?.name ?? " "} />
          <Text variant="title" size="sm" className="min-h-5 truncate" title={current?.name}>
            {current?.name}
          </Text>
          {current !== undefined && <Text variant="detail">{PLAN_NAMES[current.plan]}</Text>}
          <span className="ms-auto flex items-center gap-1.5">
            {invited > 0 && (
              <Badge variant="count" aria-hidden="true">
                {invited}
              </Badge>
            )}
            <ChevronsUpDownIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {teams.length > 0 && (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel>Personal</DropdownMenuLabel>
                {organizations
                  .filter((organization) => organization.personal)
                  .map(organizationItem)}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Teams</DropdownMenuLabel>
                {/* Past about eight teams the list scrolls on its own, so Create a team stays in reach. */}
                <ScrollArea className="max-h-72">{teams.map(organizationItem)}</ScrollArea>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onClick={() => setCreatingTeam(true)}>
            <PlusIcon aria-hidden="true" />
            Create a team
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateTeamDialog open={creatingTeam} onOpenChange={setCreatingTeam} />
    </>
  );
}
