import { createFileRoute, redirect } from "@tanstack/react-router";

import { authClient, DeleteAccountSearch } from "../account/auth-client.ts";
import { DeleteAccountPage } from "../account/delete-account-page.tsx";
import { SignedOutLayout } from "../shared/signed-out-layout.tsx";

export const Route = createFileRoute("/delete-account")({
  validateSearch: DeleteAccountSearch,
  beforeLoad: async ({ location }) => {
    const session = await authClient.getSession();
    if (session.data === null) {
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
  },
  component: DeleteAccountRoute,
});

function DeleteAccountRoute() {
  const { token } = Route.useSearch();
  return (
    <SignedOutLayout>
      <DeleteAccountPage key={token} token={token} />
    </SignedOutLayout>
  );
}
