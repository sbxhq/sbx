import { createFileRoute, notFound, rootRouteId } from "@tanstack/react-router";

/**
 * Every deeper path no page has. Without a route that matches it, the router answers not found
 * before `$slug`'s `beforeLoad` runs, so a path from before pages had a slug (`/settings/profile`,
 * in emails and in a sign-in's `redirect`) would never reach `openOrganization`'s redirect.
 */
export const Route = createFileRoute("/_signed-in/$slug/$")({
  beforeLoad: () => {
    throw notFound({ routeId: rootRouteId });
  },
});
