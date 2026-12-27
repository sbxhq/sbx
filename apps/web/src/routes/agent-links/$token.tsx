import { createFileRoute, redirect } from "@tanstack/react-router";

import { authClient } from "../../account/auth-client.ts";
import { ApproveAgentLink } from "../../agents/approve-agent-link.tsx";
import { SignedOutLayout } from "../../shared/signed-out-layout.tsx";

export const Route = createFileRoute("/agent-links/$token")({
  beforeLoad: async ({ location }) => {
    const session = await authClient.getSession();
    if (session.data === null) {
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
  },
  component: AgentLinkPage,
});

function AgentLinkPage() {
  const { token } = Route.useParams();
  return (
    <SignedOutLayout>
      <ApproveAgentLink key={token} token={token} />
    </SignedOutLayout>
  );
}
