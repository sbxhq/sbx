import { createFileRoute, redirect } from "@tanstack/react-router";

import { sandboxesQuery } from "../../../sandboxes/use-sandboxes.ts";

/**
 * An organization's address has no page of its own: it opens the sandboxes, or Get started while
 * the team has none. The layout already reads the list, so this waits only for that read.
 */
export const Route = createFileRoute("/_signed-in/$slug/")({
  beforeLoad: async ({ context, params }) => {
    const sandboxes = await context.queryClient.query({ ...sandboxesQuery, staleTime: "static" });
    if (sandboxes.length === 0) throw redirect({ to: "/$slug/get-started", params, replace: true });
    throw redirect({ to: "/$slug/sandboxes", params, replace: true });
  },
});
