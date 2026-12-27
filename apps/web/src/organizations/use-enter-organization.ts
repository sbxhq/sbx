import type { OrganizationId } from "@sbx/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { authCall, authClient } from "../account/auth-client.ts";

/**
 * Makes an organization the one you work in and opens its home page. Everything cached belonged
 * to the one you left, so it goes.
 */
export const useEnterOrganization = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async (organizationId: OrganizationId) => {
    await authCall(authClient.organization.setActive({ organizationId }));
    queryClient.clear();
    await navigate({ to: "/" });
  };
};
