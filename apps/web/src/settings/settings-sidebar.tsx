import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@sbx/ui/components/sidebar";
import { Text } from "@sbx/ui/components/text";
import { Link, useParams } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";

import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { PERSONAL_SECTIONS, type SettingsEntry, TEAM_SECTIONS } from "./settings-sections.ts";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * Settings take the sidebar over, as in Linear: one way back on top, the team's sections, then
 * yours. Billing shows only to who manages it, People only in a team.
 */
export function SettingsSidebar() {
  const slug = useSlug();
  const currentAccount = useCurrentAccount();
  const billing = useAllows("manageBilling");
  const { section } = useParams({ strict: false });
  const personal = currentAccount.data?.currentOrganization.personal !== false;
  const teamEntries = TEAM_SECTIONS.filter((entry) => {
    if (entry.section === "billing") return billing.allowed;
    if (entry.section === "people") return !personal;
    return true;
  });
  // A personal account's name is the person's own, which reads as a second "Your account".
  let teamLabel = currentAccount.data?.currentOrganization.name ?? "";
  if (personal) teamLabel = "Personal";
  const groups = [
    { label: teamLabel, entries: teamEntries },
    { label: "Your account", entries: PERSONAL_SECTIONS },
  ];
  return (
    <>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton className="h-10" render={<Link to="/" />}>
              <ChevronLeftIcon aria-hidden="true" />
              <Text variant="title">Settings</Text>
              <span className="sr-only">, back to the app</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Settings">
          {groups.map((group) => (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              <SidebarMenu>
                {group.entries.map((settingsEntry: SettingsEntry) => (
                  <SidebarMenuItem key={settingsEntry.section}>
                    <SidebarMenuButton
                      isActive={settingsEntry.section === section}
                      render={
                        <Link
                          to="/$slug/settings/$section"
                          params={{ slug, section: settingsEntry.section }}
                        />
                      }
                    >
                      <settingsEntry.icon aria-hidden="true" />
                      <span>{settingsEntry.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
    </>
  );
}
