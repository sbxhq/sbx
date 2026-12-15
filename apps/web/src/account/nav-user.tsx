import { Avatar, AvatarFallback } from "@sbx/ui/components/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@sbx/ui/components/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@sbx/ui/components/sidebar";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronsUpDownIcon,
  CircleUserIcon,
  LogOutIcon,
  SettingsIcon,
  SunMoonIcon,
} from "lucide-react";

import { useDeadLetters } from "../dead-letters/use-dead-letters.ts";
import { SettingsSections } from "../settings/settings-search.ts";
import { initials } from "../shared/initials.ts";
import { isTheme, useTheme } from "../shared/theme-provider.tsx";
import { useSignOut } from "./use-sign-out.ts";

function UserSummary({ name, email }: { name: string; email: string }) {
  return (
    <>
      <Avatar>
        <AvatarFallback>{initials(name)}</AvatarFallback>
      </Avatar>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{name}</span>
        <span className="truncate text-xs">{email}</span>
      </div>
    </>
  );
}

const deadLettersLabel = (deadLetterCount: number) => {
  if (deadLetterCount === 1) return "1 dead letter";
  return `${deadLetterCount} dead letters`;
};

export function NavUser({ user }: { user: { name: string; email: string } }) {
  const { isMobile } = useSidebar();
  const { theme, setTheme } = useTheme();
  const signOut = useSignOut();
  const navigate = useNavigate();
  const deadLetters = useDeadLetters();
  const deadLetterCount = deadLetters.data?.length ?? 0;
  let menuSide: "bottom" | "right" = "right";
  if (isMobile) menuSide = "bottom";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger render={<SidebarMenuButton size="lg" />}>
            <UserSummary name={user.name} email={user.email} />
            <ChevronsUpDownIcon className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-fit" side={menuSide} align="end" sideOffset={4}>
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                <div className="flex items-center gap-2 text-left">
                  <UserSummary name={user.name} email={user.email} />
                </div>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <SunMoonIcon />
                Theme
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={theme}
                  onValueChange={(value) => {
                    if (isTheme(value)) setTheme(value);
                  }}
                >
                  <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem
              onClick={() =>
                void navigate({
                  to: ".",
                  search: (previous) => ({ ...previous, settings: SettingsSections.Account }),
                })
              }
            >
              <CircleUserIcon />
              Account
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                void navigate({
                  to: ".",
                  search: (previous) => ({ ...previous, settings: SettingsSections.Connections }),
                })
              }
            >
              <SettingsIcon />
              Settings
              {deadLetterCount > 0 && (
                <DropdownMenuShortcut>{deadLettersLabel(deadLetterCount)}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={signOut.isPending} onClick={() => signOut.mutate()}>
              <LogOutIcon />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
