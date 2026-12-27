import { createFileRoute } from "@tanstack/react-router";

import { ResetPasswordSearch } from "../account/auth-client.ts";
import { ResetPasswordForm } from "../account/reset-password-form.tsx";
import { SignedOutLayout } from "../shared/signed-out-layout.tsx";

export const Route = createFileRoute("/reset-password")({
  validateSearch: ResetPasswordSearch,
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { token } = Route.useSearch();
  return (
    <SignedOutLayout>
      <ResetPasswordForm token={token} />
    </SignedOutLayout>
  );
}
