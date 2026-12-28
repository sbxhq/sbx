import { CookieConsent } from "@sbx/ui/components/cookie-consent";
import { Toaster } from "@sbx/ui/components/sonner";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";

import { privacyUrl } from "../shared/legal-links.ts";
import { NotFoundPage } from "../shared/not-found-page.tsx";
import { useTheme } from "../shared/theme-provider.tsx";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Root,
  notFoundComponent: NotFoundPage,
});

function Root() {
  const { theme } = useTheme();
  return (
    <>
      <Outlet />
      <Toaster theme={theme} />
      <CookieConsent privacyHref={privacyUrl} />
    </>
  );
}
