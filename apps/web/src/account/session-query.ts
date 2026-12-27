import { queryOptions } from "@tanstack/react-query";

import { authClient } from "./auth-client.ts";

/** The signed-in person's session, as Better Auth answers it; its data is null when signed out. */
export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: () => authClient.getSession(),
});
