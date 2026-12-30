import { identifyAnalyticsUser } from "@sbx/ui/lib/analytics";
import { noop } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { sessionQuery } from "../account/session-query.ts";
import { currentAccountQuery } from "../account/use-current-account.ts";
import { dropCheckoutSession } from "../billing/drop-checkout-session.ts";

export const Route = createFileRoute("/_signed-in")({
  // The session is read once and then refreshed behind each navigation, so moving between pages
  // never waits on it; signing out clears the cache, and a signed-out answer is never kept.
  beforeLoad: async ({ context, location }) => {
    // Every signed-in page reads sbx's API: its client downloads beside the session check, instead
    // of after it when the first query runs.
    void import("../shared/api-client.ts");
    dropCheckoutSession(location.href);
    const cachedSession = context.queryClient.getQueryData(sessionQuery.queryKey);
    // Every signed-in page needs the account next, so it is read beside the session.
    if (cachedSession === undefined)
      void context.queryClient.query(currentAccountQuery).catch(noop);
    const session = await context.queryClient.query({ ...sessionQuery, staleTime: "static" });
    if (cachedSession !== undefined) void context.queryClient.query(sessionQuery).catch(noop);
    if (session.data === null) {
      context.queryClient.removeQueries({ queryKey: sessionQuery.queryKey });
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
    identifyAnalyticsUser(session.data.user);
    return { session: session.data };
  },
});
