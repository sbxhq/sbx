import { identifyAnalyticsUser } from "@sbx/ui/lib/analytics";
import { noop } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { sessionQuery } from "../account/session-query.ts";
import { currentAccountQuery } from "../account/use-current-account.ts";
import { billingQuery } from "../billing/use-billing.ts";
import { dropCheckoutSession } from "../billing/drop-checkout-session.ts";
import { invitationsToMeQuery } from "../invitations/use-invitations-to-me.ts";
import { repositoriesQuery } from "../repositories/use-repositories.ts";
import { sandboxesQuery } from "../sandboxes/use-sandboxes.ts";
import { AppShell } from "../shared/app-shell.tsx";

export const Route = createFileRoute("/_signed-in")({
  // The session is read once and then refreshed behind each navigation, so moving between pages
  // never waits on it; signing out clears the cache, and a signed-out answer is never kept.
  beforeLoad: async ({ context, location }) => {
    // Every signed-in page reads sbx's API: its client downloads beside the session check, instead
    // of after it when the first query runs.
    void import("../shared/api-client.ts");
    dropCheckoutSession(location.href);
    const cachedSession = context.queryClient.getQueryData(sessionQuery.queryKey);
    const session = await context.queryClient.query({ ...sessionQuery, staleTime: "static" });
    if (cachedSession !== undefined) void context.queryClient.query(sessionQuery).catch(noop);
    if (session.data === null) {
      context.queryClient.removeQueries({ queryKey: sessionQuery.queryKey });
      throw redirect({ to: "/sign-in", search: { redirect: location.href } });
    }
    identifyAnalyticsUser(session.data.user.id);
    return { session: session.data };
  },
  // What the sidebar shows, read while the page's code loads. Billing is read for everyone, so
  // the usage strip needn't wait for the role; only who pays sees it.
  loader: ({ context: { queryClient } }) => {
    void queryClient.query(repositoriesQuery).catch(noop);
    void queryClient.query(sandboxesQuery).catch(noop);
    void queryClient.query(invitationsToMeQuery).catch(noop);
    void queryClient.query(currentAccountQuery).catch(noop);
    void queryClient.query(billingQuery).catch(noop);
  },
  component: AppShell,
});
