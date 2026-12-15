import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@sbx/ui/components/sidebar";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { BoxIcon, FolderGit2Icon, HouseIcon, UsersIcon } from "lucide-react";

import { useCurrentAccount } from "../account/use-current-account.ts";

export function NavMain() {
  const matchRoute = useMatchRoute();
  const currentAccount = useCurrentAccount();
  const inTeam = currentAccount.data?.currentOrganization.personal === false;

  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip="Home"
            isActive={Boolean(matchRoute({ to: "/" }))}
            render={<Link to="/" />}
          >
            <HouseIcon />
            <span>Home</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip="Sandboxes"
            isActive={Boolean(matchRoute({ to: "/sandboxes" }))}
            render={<Link to="/sandboxes" />}
          >
            <BoxIcon />
            <span>Sandboxes</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip="Repositories"
            isActive={Boolean(matchRoute({ to: "/repositories", fuzzy: true }))}
            render={<Link to="/repositories" />}
          >
            <FolderGit2Icon />
            <span>Repositories</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {inTeam && (
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="People"
              isActive={Boolean(matchRoute({ to: "/people" }))}
              render={<Link to="/people" />}
            >
              <UsersIcon />
              <span>People</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
    </SidebarGroup>
  );
}
