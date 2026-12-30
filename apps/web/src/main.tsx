import "@sbx/ui/globals.css";
import { TooltipProvider } from "@sbx/ui/components/tooltip";
import {
  MutationCache,
  noop,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { recordError, watchErrors } from "./feedback/recent-errors.ts";
import { routeTree } from "./routeTree.gen.ts";
import { ThemeProvider } from "./shared/theme-provider.tsx";

watchErrors();

// Data stays fresh for 30 seconds: a page opened again in that time shows what it had without
// reading it again, and every mutation invalidates what it changed. Hovering or focusing a link
// runs the next page's loader, which prefetches its queries; the query cache decides freshness.
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000 } },
  queryCache: new QueryCache({ onError: (error) => recordError(`query: ${error.message}`) }),
  mutationCache: new MutationCache({
    onError: (error) => recordError(`mutation: ${error.message}`),
  }),
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
});

declare module "@tanstack/react-router" {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- TanStack Router reads the app's router by merging into its own `Register` interface.
  interface Register {
    router: typeof router;
  }
}

// The opened page's code downloads while the session and the account are read, not after them.
const [openedRoutes] = router.getMatchedRoutes(router.latestLocation.pathname);
for (const route of openedRoutes) {
  void router.loadRouteChunk(route)?.catch(noop);
}

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root element");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
