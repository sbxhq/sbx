import { createFileRoute, redirect } from "@tanstack/react-router";

/** CLI sign-ins moved into Profile; links in emails sent before still land there. */
export const Route = createFileRoute("/_signed-in/settings/api-keys")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/$section", params: { section: "profile" }, replace: true });
  },
});
