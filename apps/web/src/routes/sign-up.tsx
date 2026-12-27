import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { RedirectSearch } from "../account/auth-client.ts";
import { gitHubAppQuery } from "../account/use-github-app.ts";
import { SignUpForm } from "../account/sign-up-form.tsx";
import { SignedOutLayout } from "../shared/signed-out-layout.tsx";

export const Route = createFileRoute("/sign-up")({
  validateSearch: RedirectSearch,
  // Whether GitHub sign-in is offered; asking starts loading sbx's API client right away.
  loader: ({ context }) => void context.queryClient.query(gitHubAppQuery).catch(noop),
  component: SignUpPage,
});

function SignUpPage() {
  const { redirect, error } = Route.useSearch();
  return (
    <SignedOutLayout>
      <SignUpForm redirect={redirect} error={error} />
    </SignedOutLayout>
  );
}
