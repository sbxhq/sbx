import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_signed-in/settings/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/$section", params: { section: "providers" }, replace: true });
  },
});
