import { createFileRoute, redirect } from "@tanstack/react-router";

import { currentAccountQuery } from "../../../account/use-current-account.ts";
import { skippedGetStarted } from "../../../onboarding/skipped-get-started.ts";

/**
 * An organization's address has no page of its own: it opens the sandboxes, or Get started while
 * the team isn't onboarded and the person hasn't skipped it. The layout just read the account; one
 * read longer ago is read again, as the team's first sandbox may have come up since.
 */
export const Route = createFileRoute("/_signed-in/$slug/")({
  beforeLoad: async ({ context, params }) => {
    const isOnboarded = async (staleTime: number | "static") => {
      const { organizations } = await context.queryClient.query({
        ...currentAccountQuery,
        staleTime,
      });
      return organizations.some(({ slug, onboardedAt }) => slug === params.slug && onboardedAt);
    };
    if (!skippedGetStarted() && !(await isOnboarded("static")) && !(await isOnboarded(5000))) {
      throw redirect({ to: "/$slug/get-started", params, replace: true });
    }
    throw redirect({ to: "/$slug/sandboxes", params, replace: true });
  },
});
