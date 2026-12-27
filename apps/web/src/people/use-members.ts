import type { OrganizationId } from "@sbx/contract";
import { noop, type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";

import { authCall, authClient } from "../account/auth-client.ts";
import { currentAccountQuery } from "../account/use-current-account.ts";

/** The organization's members; waits while the organization isn't known yet. */
export const membersQuery = (organizationId: OrganizationId | undefined) =>
  queryOptions({
    queryKey: ["members", organizationId],
    queryFn: () => authCall(authClient.organization.listMembers({ query: { organizationId } })),
    enabled: organizationId !== undefined,
  });

export const useMembers = (organizationId: OrganizationId | undefined) =>
  useQuery(membersQuery(organizationId));

/**
 * For a route's loader: the current organization's members, read once the account says which it is.
 * A failed read is the page's to show, so it never becomes an unhandled rejection here.
 */
export const prefetchMembers = (queryClient: QueryClient) =>
  queryClient
    .query({ ...currentAccountQuery, staleTime: "static" })
    .then((currentAccount) =>
      queryClient.query(membersQuery(currentAccount.currentOrganization.id)).catch(noop),
    )
    .catch(() => undefined);
