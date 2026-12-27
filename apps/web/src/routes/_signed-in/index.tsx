import { createFileRoute, redirect } from "@tanstack/react-router";

import { sandboxesQuery } from "../../sandboxes/use-sandboxes.ts";

/**
 * `/` has no page: it opens the sandboxes, or Get started while the team has none. The layout
 * already reads the list, so this waits only for that read.
 */
export const Route = createFileRoute("/_signed-in/")({
  beforeLoad: async ({ context }) => {
    const sandboxes = await context.queryClient.query({ ...sandboxesQuery, staleTime: "static" });
    if (sandboxes.length === 0) throw redirect({ to: "/get-started", replace: true });
    throw redirect({ to: "/sandboxes", replace: true });
  },
});
