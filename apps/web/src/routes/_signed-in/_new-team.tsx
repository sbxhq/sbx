import { createFileRoute, Outlet } from "@tanstack/react-router";

import { NewTeamLayout } from "../../organizations/new-team-layout.tsx";

/** Naming a new team and creating it once paid share one layout, so only the left half changes. */
export const Route = createFileRoute("/_signed-in/_new-team")({ component: NewTeamPages });

function NewTeamPages() {
  return (
    <NewTeamLayout>
      <Outlet />
    </NewTeamLayout>
  );
}
