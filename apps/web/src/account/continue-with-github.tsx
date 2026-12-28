import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { Button } from "@sbx/ui/components/button";
import { FieldError } from "@sbx/ui/components/field";
import { Text } from "@sbx/ui/components/text";
import { useMutation } from "@tanstack/react-query";

import { authCall, authClient, errorMessage, pathInsideApp } from "./auth-client.ts";
import { githubSignInErrorMessage } from "./github-sign-in-error-message.ts";
import { GitHubMark } from "../shared/github-mark.tsx";
import { useGitHubApp } from "./use-github-app.ts";

/**
 * Signing in with GitHub, and the line between it and the form under it; nothing while this sbx
 * has no GitHub App. GitHub sends a failure back to this page in `error`.
 */
export function ContinueWithGitHub(props: {
  redirect: string | undefined;
  error: string | undefined;
}) {
  const githubApp = useGitHubApp();
  const signIn = useMutation({
    mutationFn: () => {
      // Back on this page with the query it had (an invitation's key too); Better Auth adds `error`.
      const errorSearch = new URLSearchParams(window.location.search);
      errorSearch.delete("error");
      errorSearch.set("redirect", pathInsideApp(props.redirect));
      captureAnalyticsEvent("github sign-in started");
      return authCall(
        authClient.signIn.social({
          provider: "github",
          callbackURL: pathInsideApp(props.redirect),
          errorCallbackURL: `${window.location.pathname}?${errorSearch.toString()}`,
        }),
      );
    },
  });
  if (githubApp.data === null || githubApp.data === undefined) return null;
  let problem: string | undefined;
  if (props.error !== undefined) problem = githubSignInErrorMessage(props.error);
  if (signIn.error !== null) problem = errorMessage(signIn.error);
  return (
    <>
      <div className="grid gap-2">
        <Button
          variant="outline"
          className="w-full"
          disabled={signIn.isPending || signIn.isSuccess}
          onClick={() => signIn.mutate()}
        >
          <GitHubMark />
          Continue with GitHub
        </Button>
        {problem !== undefined && <FieldError className="text-center">{problem}</FieldError>}
      </div>
      <Text render={<div />} className="flex items-center gap-3">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </Text>
    </>
  );
}
