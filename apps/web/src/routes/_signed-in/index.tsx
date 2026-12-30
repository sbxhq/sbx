import { createFileRoute, redirect } from "@tanstack/react-router";

import { currentAccountQuery } from "../../account/use-current-account.ts";

/** `/` opens the organization the person used last, their own at first. */
export const Route = createFileRoute("/_signed-in/")({
  beforeLoad: async ({ context }) => {
    const { currentOrganization } = await context.queryClient.query({
      ...currentAccountQuery,
      staleTime: "static",
    });
    throw redirect({ to: "/$slug", params: { slug: currentOrganization.slug }, replace: true });
  },
});
