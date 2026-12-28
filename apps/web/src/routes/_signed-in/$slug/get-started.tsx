import { createFileRoute } from "@tanstack/react-router";

import { GetStartedPage } from "../../../onboarding/get-started-page.tsx";

export const Route = createFileRoute("/_signed-in/$slug/get-started")({
  component: GetStartedPage,
});
