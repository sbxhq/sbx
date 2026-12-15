import { createFileRoute } from "@tanstack/react-router";

import { RedirectSearch } from "../account/auth-client.ts";
import { SignInForm } from "../account/sign-in-form.tsx";

export const Route = createFileRoute("/sign-in")({
  validateSearch: RedirectSearch,
  component: SignInPage,
});

function SignInPage() {
  const { redirect, error } = Route.useSearch();
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <SignInForm redirect={redirect} error={error} />
      </div>
    </div>
  );
}
