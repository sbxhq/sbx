import { createFileRoute } from "@tanstack/react-router";

import { ForgotPasswordForm } from "../account/forgot-password-form.tsx";
import { SignedOutLayout } from "../shared/signed-out-layout.tsx";

export const Route = createFileRoute("/forgot-password")({ component: ForgotPasswordPage });

function ForgotPasswordPage() {
  return (
    <SignedOutLayout>
      <ForgotPasswordForm />
    </SignedOutLayout>
  );
}
