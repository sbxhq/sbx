import { Alert, AlertDescription } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldSeparator } from "@sbx/ui/components/field";
import { useMutation } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";

import { authCall, authClient, errorMessage, pathInsideApp } from "./auth-client.ts";
import { githubSignInErrorMessage } from "./github-sign-in-error.ts";
import { GitHubMark } from "./github-mark.tsx";
import { useGitHubApp } from "./use-github-app.ts";

/** Signs in or signs up with GitHub; shown only when sbx has a GitHub App. */
export function ContinueWithGitHub({
  redirect,
  error,
}: {
  redirect: string | undefined;
  error: string | undefined;
}) {
  const githubApp = useGitHubApp();
  const { pathname } = useLocation();
  const target = pathInsideApp(redirect);
  const continueWithGitHub = useMutation({
    mutationFn: () => {
      const returnTo = new URLSearchParams();
      if (redirect !== undefined) returnTo.set("redirect", redirect);
      return authCall(
        authClient.signIn.social({
          provider: "github",
          callbackURL: target,
          // Better Auth adds `error` to this page when GitHub or the linking rules say no.
          errorCallbackURL: `${pathname}?${returnTo.toString()}`,
        }),
      );
    },
  });

  if (!githubApp.data) return null;
  return (
    <>
      <Field>
        <Button
          variant="outline"
          type="button"
          disabled={continueWithGitHub.isPending || continueWithGitHub.isSuccess}
          onClick={() => continueWithGitHub.mutate()}
        >
          <GitHubMark />
          Continue with GitHub
        </Button>
        {error !== undefined && (
          <Alert variant="destructive">
            <AlertDescription>{githubSignInErrorMessage(error)}</AlertDescription>
          </Alert>
        )}
        {continueWithGitHub.isError && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(continueWithGitHub.error)}</AlertDescription>
          </Alert>
        )}
      </Field>
      <FieldSeparator>or with email</FieldSeparator>
    </>
  );
}
