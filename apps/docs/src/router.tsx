import { createRouter, lazyRouteComponent } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    defaultPreload: "intent",
    scrollRestoration: true,
    // most visits never render it
    defaultNotFoundComponent: lazyRouteComponent(
      () => import("@/components/not-found"),
      "NotFound",
    ),
  });
}
