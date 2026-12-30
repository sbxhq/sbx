import type { Me } from "@sbx/contract";
import type { QueryClient } from "@tanstack/react-query";
import { notFound, type ParsedLocation, redirect, rootRouteId } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { authCall, authClient } from "../account/auth-client.ts";
import { sessionQuery } from "../account/session-query.ts";
import { currentAccountQuery } from "../account/use-current-account.ts";
import { rememberOpenedOrganization } from "../shared/early-reads.ts";
import { viewedOrganization, viewOrganization } from "../shared/viewed-organization.ts";

/**
 * The first part of an organization's page's path, which a path from before pages had their
 * organization's slug in front starts with (`/sandboxes`). Each is reserved, so no slug is one.
 */
const isOrganizationPage = Schema.is(
  Schema.Literals(["sandboxes", "repositories", "settings", "get-started"]),
);

/**
 * Opens the organization a URL names by its slug, before its page loads: this tab's calls name it
 * from now on, and it becomes the session's active organization, where `/` and a new tab go. What
 * was cached belonged to the one shown before, so it goes. A slug none of the person's
 * organizations has is not found; the list is read again first, as it may have just changed (a
 * team joined, a slug changed in another tab). An old path (`/sandboxes/…`, still in emails, bookmarks
 * and links others built) is the same page in the organization the tab or the session is in.
 */
export const openOrganization = async (
  queryClient: QueryClient,
  slug: string,
  parsedLocation: ParsedLocation,
  preload: boolean,
) => {
  const organizationOf = (me: Me) =>
    me.organizations.find((organization) => organization.slug === slug);
  const cachedAccount = await queryClient.query({ ...currentAccountQuery, staleTime: "static" });
  if (isOrganizationPage(slug)) {
    throw redirect({
      href: `/${cachedAccount.currentOrganization.slug}${parsedLocation.href}`,
      replace: true,
    });
  }
  const organization =
    organizationOf(cachedAccount) ??
    organizationOf(await queryClient.query({ ...currentAccountQuery, staleTime: 0 }));
  if (organization === undefined) throw notFound({ routeId: rootRouteId });
  const shown = viewedOrganization();
  if (organization.id === shown) return;
  // Hovering a link to another organization must not switch this tab to it.
  if (preload && shown !== undefined) throw notFound({ routeId: rootRouteId });
  viewOrganization(organization.id);
  rememberOpenedOrganization(slug, organization.id);
  const session = queryClient.getQueryData(sessionQuery.queryKey);
  if (shown !== undefined || cachedAccount.currentOrganization.id !== organization.id) {
    queryClient.clear();
  }
  if (session?.data?.session.activeOrganizationId !== organization.id) {
    await authCall(authClient.organization.setActive({ organizationId: organization.id }));
  }
};
