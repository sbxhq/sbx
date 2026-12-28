import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { useMutation } from "@tanstack/react-query";

import { authCall, authClient } from "./auth-client.ts";

/**
 * Sends the person to GitHub to link their account. GitHub returns them to `callbackURL`, where
 * Better Auth adds `error` when it refused the link.
 */
export const useLinkGitHub = (callbackURL: string) =>
  useMutation({
    mutationFn: () =>
      authCall(
        authClient.linkSocial({
          provider: "github",
          callbackURL,
          errorCallbackURL: callbackURL,
        }),
      ),
    onSuccess: () => captureAnalyticsEvent("github linked"),
  });
