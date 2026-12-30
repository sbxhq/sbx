import { Button } from "@sbx/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@sbx/ui/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@sbx/ui/components/tooltip";
import { Link, useMatchRoute } from "@tanstack/react-router";
import {
  BoxIcon,
  FolderGit2Icon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  RocketIcon,
  SettingsIcon,
  SunIcon,
} from "lucide-react";

import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useSignOut } from "../account/use-sign-out.ts";
import { UsageStrip } from "../billing/usage-strip.tsx";
import { useBilling } from "../billing/use-billing.ts";
import { InvitationCards } from "../invitations/invitation-cards.tsx";
import { useInvitationsToMe } from "../invitations/use-invitations-to-me.ts";
import { OrganizationSwitcher } from "../organizations/organization-switcher.tsx";
import { useRepositories } from "../repositories/use-repositories.ts";
import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { isTheme, useTheme } from "./theme-provider.tsx";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * Where you are, then what you work on, and at the bottom settings, the theme and signing out.
 * Invitations and usage arrive late, so they sit above those and grow into the empty space, moving nothing above
 * them.
 */
export function AppSidebar() {
  const slug = useSlug();
  const matchRoute = useMatchRoute();
  const sandboxes = useSandboxes();
  const repositories = useRepositories();
  const setsUp = useAllows("manageConnections");
  const organization = useCurrentAccount().data?.organizations.find((each) => each.slug === slug);
  return (
    <>
      <SidebarHeader>
        <OrganizationSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <nav aria-label="App">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={Boolean(
                    matchRoute({ to: "/$slug/sandboxes", params: { slug }, fuzzy: true }),
                  )}
                  render={<Link to="/$slug/sandboxes" params={{ slug }} />}
                >
                  <BoxIcon aria-hidden="true" />
                  <span>Sandboxes</span>
                </SidebarMenuButton>
                <Count value={sandboxes.data?.length} />
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={Boolean(
                    matchRoute({ to: "/$slug/repositories", params: { slug }, fuzzy: true }),
                  )}
                  render={<Link to="/$slug/repositories" params={{ slug }} />}
                >
                  <FolderGit2Icon aria-hidden="true" />
                  <span>Repositories</span>
                </SidebarMenuButton>
                <Count value={repositories.data?.length} />
              </SidebarMenuItem>
              {setsUp.allowed && organization?.onboardedAt === null && (
                <SidebarMenuItem>
                  <SidebarMenuButton render={<Link to="/$slug/get-started" params={{ slug }} />}>
                    <RocketIcon aria-hidden="true" />
                    <span>Get started</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </nav>
        </SidebarGroup>
        <Notices />
      </SidebarContent>
      <SidebarFooter>
        <div className="flex items-center gap-1">
          <SidebarMenu className="flex-1">
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={Boolean(
                  matchRoute({ to: "/$slug/settings", params: { slug }, fuzzy: true }),
                )}
                render={<Link to="/$slug/settings" params={{ slug }} />}
              >
                <SettingsIcon aria-hidden="true" />
                <span>Settings</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <ThemeMenu />
          <SignOutButton />
        </div>
      </SidebarFooter>
    </>
  );
}

const THEMES = [
  { value: "system", label: "System", Icon: MonitorIcon },
  { value: "light", label: "Light", Icon: SunIcon },
  { value: "dark", label: "Dark", Icon: MoonIcon },
] as const;

/** The theme, behind a button that shows the one picked. */
function ThemeMenu() {
  const { theme, setTheme } = useTheme();
  const current = THEMES.find((each) => each.value === theme) ?? THEMES[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon" aria-label={`Theme: ${current.label}`} />}
      >
        <current.Icon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => {
            if (isTheme(value)) setTheme(value);
          }}
        >
          {THEMES.map(({ value, label, Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon aria-hidden="true" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Signs out; who you are signed in as shows on hover and focus. */
function SignOutButton() {
  const signOut = useSignOut();
  const email = useCurrentAccount().data?.user.email;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label="Sign out"
            disabled={signOut.isPending}
            onClick={() => signOut.mutate()}
          />
        }
      >
        <LogOutIcon aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent side="top" className="grid">
        <span>Sign out</span>
        {email !== undefined && <span className="opacity-70">{email}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/** Shown once both have answered, so the second never pushes the first up. */
function Notices() {
  const invitations = useInvitationsToMe();
  const currentAccount = useCurrentAccount();
  const { allowed } = useAllows("manageBilling");
  const billing = useBilling({ enabled: allowed });
  if (invitations.isPending || currentAccount.isPending || (allowed && billing.isPending)) {
    return null;
  }
  return (
    <SidebarGroup className="mt-auto">
      <div className="grid gap-2">
        <InvitationCards />
        <UsageStrip />
      </div>
    </SidebarGroup>
  );
}

function Count(props: { value: number | undefined }) {
  if (props.value === undefined) return null;
  return (
    <SidebarMenuBadge>
      <span className="sr-only">, </span>
      {props.value.toLocaleString()}
    </SidebarMenuBadge>
  );
}
