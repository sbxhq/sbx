import { createFileRoute, redirect } from "@tanstack/react-router";

/** CLI sign-ins moved into Profile; links in emails sent before still land there. */
export const Route = createFileRoute("/_signed-in/$slug/settings/api-keys")({
  beforeLoad: ({ params }) => {
    throw redirect({
      to: "/$slug/settings/$section",
      params: { ...params, section: "profile" },
      replace: true,
    });
  },
});
