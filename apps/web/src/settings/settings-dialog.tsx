import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@sbx/ui/components/breadcrumb";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@sbx/ui/components/dialog";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@sbx/ui/components/sidebar";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  BotIcon,
  CircleUserIcon,
  CreditCardIcon,
  DatabaseIcon,
  InboxIcon,
  ServerIcon,
} from "lucide-react";

import { AccountSection } from "../account/account-section.tsx";
import { CodingAgentsSection } from "../agents/coding-agents-section.tsx";
import { BillingSection } from "../billing/billing-section.tsx";
import { DeadLettersSection } from "../dead-letters/dead-letters-section.tsx";
import { useDeadLetters } from "../dead-letters/use-dead-letters.ts";
import { ConnectionsSection } from "../connections/connections-section.tsx";
import { ServicesSection } from "../services/services-section.tsx";
import { type SettingsSection, SettingsSections } from "./settings-search.ts";

const SECTIONS = [
  { id: SettingsSections.Account, name: "Account", icon: CircleUserIcon },
  { id: SettingsSections.Connections, name: "Connections", icon: ServerIcon },
  { id: SettingsSections.Services, name: "Services", icon: DatabaseIcon },
  { id: SettingsSections.CodingAgents, name: "Coding agents", icon: BotIcon },
  { id: SettingsSections.Billing, name: "Billing", icon: CreditCardIcon },
  { id: SettingsSections.DeadLetters, name: "Dead letters", icon: InboxIcon },
] as const;

const NAMES: { readonly [Section in SettingsSection]: string } = {
  [SettingsSections.Account]: "Account",
  [SettingsSections.Connections]: "Connections",
  [SettingsSections.Services]: "Services",
  [SettingsSections.CodingAgents]: "Coding agents",
  [SettingsSections.Billing]: "Billing",
  [SettingsSections.DeadLetters]: "Dead letters",
};

function SectionContent(props: { section: SettingsSection }) {
  switch (props.section) {
    case SettingsSections.Account:
      return <AccountSection />;
    case SettingsSections.Connections:
      return <ConnectionsSection />;
    case SettingsSections.Services:
      return <ServicesSection />;
    case SettingsSections.CodingAgents:
      return <CodingAgentsSection />;
    case SettingsSections.Billing:
      return <BillingSection />;
    case SettingsSections.DeadLetters:
      return <DeadLettersSection />;
  }
}

/**
 * The person's account and the organization's settings (shadcn's `sidebar-13`), open while
 * `?settings=` names a section.
 */
export function SettingsDialog() {
  const { settings } = useSearch({ from: "/_signed-in" });
  const navigate = useNavigate();
  const deadLetters = useDeadLetters();
  // Dead letters show only when there are any, or while that section is open.
  const visibleSections = SECTIONS.filter((section) => {
    if (section.id === settings) return true;
    if (section.id === SettingsSections.DeadLetters) return (deadLetters.data?.length ?? 0) > 0;
    return true;
  });
  const showSection = (section: SettingsSection | undefined) =>
    navigate({
      to: ".",
      search: (previous) => ({
        ...previous,
        settings: section,
        error: undefined,
        checkout: undefined,
      }),
    });

  return (
    <Dialog
      open={settings !== undefined}
      onOpenChange={(open) => {
        if (!open) void showSection(undefined);
      }}
    >
      <DialogContent padding="none" className="md:max-h-[500px] md:max-w-[700px] lg:max-w-[800px]">
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <DialogDescription className="sr-only">
          Your account and the organization&apos;s settings.
        </DialogDescription>
        <SidebarProvider className="min-h-0 items-start">
          <Sidebar collapsible="none" className="hidden md:flex">
            <SidebarContent>
              <SidebarGroup>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {visibleSections.map((section) => (
                      <SidebarMenuItem key={section.id}>
                        <SidebarMenuButton
                          isActive={section.id === settings}
                          onClick={() => void showSection(section.id)}
                        >
                          <section.icon />
                          <span>{section.name}</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarContent>
          </Sidebar>
          <main className="flex h-[480px] flex-1 flex-col overflow-hidden">
            <header className="flex h-16 shrink-0 items-center gap-2">
              <div className="flex items-center gap-2 px-4">
                <Breadcrumb>
                  <BreadcrumbList>
                    <BreadcrumbItem className="hidden md:block">Settings</BreadcrumbItem>
                    <BreadcrumbSeparator className="hidden md:block" />
                    <BreadcrumbItem>
                      {settings !== undefined && <BreadcrumbPage>{NAMES[settings]}</BreadcrumbPage>}
                    </BreadcrumbItem>
                  </BreadcrumbList>
                </Breadcrumb>
              </div>
            </header>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 pt-0">
              {settings !== undefined && <SectionContent section={settings} />}
            </div>
          </main>
        </SidebarProvider>
      </DialogContent>
    </Dialog>
  );
}
