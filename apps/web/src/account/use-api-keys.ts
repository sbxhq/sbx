import { apiKeyClient } from "@better-auth/api-key/client";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { createAuthClient } from "better-auth/react";

import { authCall } from "./auth-client.ts";

// Its own client: with this plugin, Better Auth's types can't be named in an export's declaration.
const apiKeyAuthClient = createAuthClient({ plugins: [apiKeyClient()] });

/** The keys that act as you: one per machine `sbx login` signed in. */
export const apiKeysQuery = queryOptions({
  queryKey: ["api-keys"],
  queryFn: () => authCall(apiKeyAuthClient.apiKey.list()),
});

export const useApiKeys = () => useQuery(apiKeysQuery);

export const deleteApiKey = (keyId: string) => authCall(apiKeyAuthClient.apiKey.delete({ keyId }));
