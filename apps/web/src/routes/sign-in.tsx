import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { RedirectSearch } from "../account/auth-client.ts";
import { gitHubAppQuery } from "../account/use-github-app.ts";
import { SignInForm } from "../account/sign-in-form.tsx";
import { SignedOutLayout } from "../shared/signed-out-layout.tsx";

export const Route = createFileRoute("/sign-in")({
  validateSearch: RedirectSearch,
  // Whether GitHub sign-in is offered; asking starts loading sbx's API client right away.
  loader: ({ context }) => void context.queryClient.query(gitHubAppQuery).catch(noop),
  component: SignInPage,
});

function SignInPage() {
  const { redirect, error } = Route.useSearch();
  return (
    <SignedOutLayout>
      <SignInForm redirect={redirect} error={error} />
    </SignedOutLayout>
  );
}
