import { captureAnalyticsEvent, forgetAnalyticsUser } from "@sbx/ui/lib/analytics";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";

import { forgetEarlyReads } from "../shared/early-reads.ts";
import { authCall, authClient, errorMessage } from "./auth-client.ts";

export function useSignOut(redirectTo?: string) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => authCall(authClient.signOut()),
    onSuccess: async () => {
      queryClient.clear();
      forgetEarlyReads();
      captureAnalyticsEvent("signed out");
      forgetAnalyticsUser();
      await navigate({ to: "/sign-in", search: { redirect: redirectTo } });
    },
    onError: (error) => toast.error(`Couldn't sign out: ${errorMessage(error)}`),
  });
}
