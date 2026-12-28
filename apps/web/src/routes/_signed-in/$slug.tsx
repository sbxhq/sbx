import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { currentAccountQuery } from "../../account/use-current-account.ts";
import { billingQuery } from "../../billing/use-billing.ts";
import { invitationsToMeQuery } from "../../invitations/use-invitations-to-me.ts";
import { openOrganization } from "../../organizations/open-organization.ts";
import { repositoriesQuery } from "../../repositories/use-repositories.ts";
import { sandboxesQuery } from "../../sandboxes/use-sandboxes.ts";
import { AppShell } from "../../shared/app-shell.tsx";

/** Every page of an organization, under its slug, which says which organization the page shows. */
export const Route = createFileRoute("/_signed-in/$slug")({
  beforeLoad: ({ context, params, location, preload }) =>
    openOrganization(context.queryClient, params.slug, location, preload),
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
