import type { OrganizationId } from "@sbx/contract";
import { useQuery } from "@tanstack/react-query";

import { authCall, authClient } from "../account/auth-client.ts";

/** The organization's members; waits while the organization isn't known yet. */
export const useMembers = (organizationId: OrganizationId | undefined) =>
  useQuery({
    queryKey: ["members", organizationId],
    queryFn: () => authCall(authClient.organization.listMembers({ query: { organizationId } })),
    enabled: organizationId !== undefined,
  });
