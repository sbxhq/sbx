import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "./auth-client.ts";

export function useSignOut(redirectTo?: string) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => authCall(authClient.signOut()),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/sign-in", search: { redirect: redirectTo } });
    },
    onError: (error) => toast.error(`Could not sign out: ${errorMessage(error)}`),
  });
}
