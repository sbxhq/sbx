import type { OrganizationId } from "@sbx/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { currentAccountQuery } from "../account/use-current-account.ts";

/**
 * Opens an organization's home page, which makes it the one this tab and the session are in
 * (`openOrganization`). Its slug is read again, as a team just joined isn't in the list yet.
 */
export const useEnterOrganization = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async (organizationId: OrganizationId) => {
    const currentAccount = await queryClient.query({ ...currentAccountQuery, staleTime: 0 });
    const entered = currentAccount.organizations.find(
      (organization) => organization.id === organizationId,
    );
    if (entered === undefined) throw new Error("You're not a member of this team.");
    await navigate({ to: "/$slug", params: { slug: entered.slug } });
  };
};
