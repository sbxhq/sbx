import { createFileRoute } from "@tanstack/react-router";

import { PeopleSection } from "../../people/people-section.tsx";

export const Route = createFileRoute("/_signed-in/people")({ component: PeoplePage });

function PeoplePage() {
  return (
    <main>
      <PeopleSection />
    </main>
  );
}
