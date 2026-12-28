import { createFileRoute, redirect } from "@tanstack/react-router";

import { currentAccountQuery } from "../../account/use-current-account.ts";

/** `/` opens the person's own workspace, whichever team they were last in. */
export const Route = createFileRoute("/_signed-in/")({
  beforeLoad: async ({ context }) => {
    const currentAccount = await context.queryClient.query({
      ...currentAccountQuery,
      staleTime: "static",
    });
    const personal =
      currentAccount.organizations.find((organization) => organization.personal) ??
      currentAccount.currentOrganization;
    throw redirect({ to: "/$slug", params: { slug: personal.slug }, replace: true });
  },
});
