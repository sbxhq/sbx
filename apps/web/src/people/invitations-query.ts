import type { OrganizationId } from "@sbx/contract";
import { queryOptions } from "@tanstack/react-query";

import { authCall, authClient } from "../account/auth-client.ts";

/** The organization's invitations, answered or not; waits while the organization isn't known yet. */
export const invitationsQuery = (organizationId: OrganizationId | undefined) =>
  queryOptions({
    queryKey: ["invitations", organizationId],
    queryFn: () => authCall(authClient.organization.listInvitations({ query: { organizationId } })),
    enabled: organizationId !== undefined,
  });
