import { Toaster } from "@sbx/ui/components/sonner";
import { createRootRoute, Outlet } from "@tanstack/react-router";

import { useTheme } from "../shared/theme-provider.tsx";

export const Route = createRootRoute({ component: Root });

function Root() {
  const { theme } = useTheme();
  return (
    <>
      <Outlet />
      <Toaster theme={theme} />
    </>
  );
}
