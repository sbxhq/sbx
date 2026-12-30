import { createFileRoute, redirect } from "@tanstack/react-router";

import { currentAccountQuery } from "../../../account/use-current-account.ts";
import { skippedGetStarted } from "../../../onboarding/skipped-get-started.ts";

/**
 * An organization's address has no page of its own: it opens the sandboxes. Someone new, in no team,
 * gets Get started first, until their first sandbox came up or they skipped it; anyone in a team
 * finds it in the sidebar. The layout just read the account; one read longer ago is read again, as
 * the first sandbox may have come up since.
 */
export const Route = createFileRoute("/_signed-in/$slug/")({
  beforeLoad: async ({ context, params }) => {
    const opensSandboxes = async (staleTime: number | "static") => {
      const { organizations } = await context.queryClient.query({
        ...currentAccountQuery,
        staleTime,
      });
      return organizations.some(({ onboardedAt, personal }) => !personal || onboardedAt !== null);
    };
    if (
      !skippedGetStarted() &&
      !(await opensSandboxes("static")) &&
      !(await opensSandboxes(5000))
    ) {
      throw redirect({ to: "/$slug/get-started", params, replace: true });
    }
    throw redirect({ to: "/$slug/sandboxes", params, replace: true });
  },
});
