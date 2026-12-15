import { Separator } from "@sbx/ui/components/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@sbx/ui/components/sidebar";
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";

import { authClient } from "../account/auth-client.ts";
import { dropCheckoutSession } from "../billing/drop-checkout-session.ts";
import { SettingsDialog } from "../settings/settings-dialog.tsx";
import { SettingsSearch } from "../settings/settings-search.ts";
import { AppSidebar } from "../shared/app-sidebar.tsx";

export const Route = createFileRoute("/_signed-in")({
  validateSearch: SettingsSearch,
  beforeLoad: async ({ location }) => {
    dropCheckoutSession(location.href);
    const session = await authClient.getSession();
    if (session.data === null) {
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
    return { session: session.data };
  },
  component: SignedInLayout,
});

function SignedInLayout() {
  const { session } = Route.useRouteContext();
  return (
    <SidebarProvider>
      <AppSidebar user={{ name: session.user.name, email: session.user.email }} />
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center gap-2 transition-all ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12">
          <div className="flex items-center gap-2 px-4">
            <SidebarTrigger />
            <Separator orientation="vertical" />
          </div>
        </header>
        <div className="flex flex-1 flex-col gap-4 p-4 pt-0">
          <div className="w-full max-w-3xl">
            <Outlet />
          </div>
        </div>
      </SidebarInset>
      <SettingsDialog />
    </SidebarProvider>
  );
}
