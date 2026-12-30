import { createFileRoute, redirect } from "@tanstack/react-router";

/** An organization's address has no page of its own: it opens the sandboxes. */
export const Route = createFileRoute("/_signed-in/$slug/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/$slug/sandboxes", params, replace: true });
  },
});
