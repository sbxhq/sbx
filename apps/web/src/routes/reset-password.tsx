import { createFileRoute } from "@tanstack/react-router";

import { ResetPasswordSearch } from "../account/auth-client.ts";
import { ResetPasswordForm } from "../account/reset-password-form.tsx";

export const Route = createFileRoute("/reset-password")({
  validateSearch: ResetPasswordSearch,
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { token } = Route.useSearch();
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <ResetPasswordForm token={token} />
      </div>
    </div>
  );
}
