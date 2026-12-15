import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";

import { AuthError, errorMessage } from "./auth-client.ts";

export function SignInStatus({ error }: { error: Error | null }) {
  if (error === null) return null;
  if (error instanceof AuthError && error.code === "EMAIL_NOT_VERIFIED") {
    return (
      <Alert>
        <AlertTitle>Confirm your email first</AlertTitle>
        <AlertDescription>
          We sent a new confirmation link to your address. Open it, then sign in.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not sign in</AlertTitle>
      <AlertDescription>{errorMessage(error)}</AlertDescription>
    </Alert>
  );
}
