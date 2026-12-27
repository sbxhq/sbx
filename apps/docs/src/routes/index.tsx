import { createFileRoute, redirect } from "@tanstack/react-router";

// getsbx.com/ is the landing site's; this route only gives the SPA shell a page to render.
export const Route = createFileRoute("/")({
  beforeLoad: () => {
    throw redirect({ to: "/docs/$", params: { _splat: "" } });
  },
});
