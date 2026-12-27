import { queryOptions, useQuery } from "@tanstack/react-query";

import { authCall, authClient } from "./auth-client.ts";

/** How the person signs in: a password, GitHub, or both. */
export const signInMethodsQuery = queryOptions({
  queryKey: ["sign-in-methods"],
  queryFn: () => authCall(authClient.listAccounts()),
});

export const useSignInMethods = () => useQuery(signInMethodsQuery);
