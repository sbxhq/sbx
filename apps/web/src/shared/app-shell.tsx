import { Sidebar, SidebarInset, SidebarProvider } from "@sbx/ui/components/sidebar";
import { Outlet, useMatchRoute } from "@tanstack/react-router";

import { useWaitsForTrial } from "../billing/use-waits-for-trial.ts";
import { FeedbackBubble } from "../feedback/feedback-bubble.tsx";
import { SettingUpAccount } from "../onboarding/setting-up-account.tsx";
import { SetupGuide } from "../onboarding/setup-guide.tsx";
import { SettingsSidebar } from "../settings/settings-sidebar.tsx";
import { AppSidebar } from "./app-sidebar.tsx";
import { useSlug } from "../organizations/use-slug.ts";

/**
 * Everything signed in: one sidebar on the sidebar's color and the page beside it on the page's,
 * with no line between. Settings take the sidebar over; on a phone it is a drawer. Get started has
 * no sidebar: it is a split pane of its own. A new person sees none of it until their trial has
 * started.
 */
export function AppShell() {
  const slug = useSlug();
  const matchRoute = useMatchRoute();
  const waitsForTrial = useWaitsForTrial();
  const inSettings = Boolean(matchRoute({ to: "/$slug/settings", params: { slug }, fuzzy: true }));
  if (waitsForTrial) return <SettingUpAccount />;
  // The provider stays around Get started too, so a page that leaves or enters it never draws
  // its sidebar trigger outside one.
  if (matchRoute({ to: "/$slug/get-started", params: { slug } })) {
    return (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    );
  }
  return (
    <SidebarProvider>
      <Sidebar>
        {inSettings && <SettingsSidebar />}
        {!inSettings && <AppSidebar />}
      </Sidebar>
      <SidebarInset>
        <Outlet />
        <SetupGuide />
      </SidebarInset>
      <FeedbackBubble />
    </SidebarProvider>
  );
}
