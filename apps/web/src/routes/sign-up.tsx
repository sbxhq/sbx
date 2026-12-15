import { createFileRoute } from "@tanstack/react-router";

import { RedirectSearch } from "../account/auth-client.ts";
import { SignUpForm } from "../account/sign-up-form.tsx";

export const Route = createFileRoute("/sign-up")({
  validateSearch: RedirectSearch,
  component: SignUpPage,
});

function SignUpPage() {
  const { redirect, error } = Route.useSearch();
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <SignUpForm redirect={redirect} error={error} />
      </div>
    </div>
  );
}
