import { createFileRoute } from "@tanstack/react-router";

import { SandboxesCard } from "../../sandboxes/sandboxes-card.tsx";

export const Route = createFileRoute("/_signed-in/sandboxes")({ component: SandboxesPage });

function SandboxesPage() {
  return (
    <main>
      <SandboxesCard />
    </main>
  );
}
