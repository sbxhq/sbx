import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_signed-in/$slug/settings/")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/$slug/settings/$section",
      params: { ...params, section: "providers" },
      replace: true,
    });
  },
});
