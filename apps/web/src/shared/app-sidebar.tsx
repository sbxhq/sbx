import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@sbx/ui/components/sidebar";

import { NavUser } from "../account/nav-user.tsx";
import { TeamSwitcher } from "../organizations/team-switcher.tsx";
import { NavMain } from "./nav-main.tsx";

export function AppSidebar({ user }: { user: { name: string; email: string } }) {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <TeamSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <NavMain />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
