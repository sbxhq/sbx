import { createFileRoute } from "@tanstack/react-router";

import { AccountCard } from "../../account/account-card.tsx";
import { MyInvitationsCard } from "../../invitations/my-invitations-card.tsx";

export const Route = createFileRoute("/_signed-in/")({ component: HomePage });

function HomePage() {
  return (
    <main className="flex flex-col gap-6">
      <AccountCard />
      <MyInvitationsCard />
    </main>
  );
}
