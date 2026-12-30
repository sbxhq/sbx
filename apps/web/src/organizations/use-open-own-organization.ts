import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { currentAccountQuery } from "../account/use-current-account.ts";

/** Opens the person's own organization, after the team this tab shows is no longer theirs. */
export const useOpenOwnOrganization = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    const { organizations } = await queryClient.query({
      ...currentAccountQuery,
      staleTime: "static",
    });
    const own = organizations.find((organization) => organization.personal);
    if (own === undefined) return navigate({ to: "/" });
    return navigate({ to: "/$slug/sandboxes", params: { slug: own.slug } });
  };
};
