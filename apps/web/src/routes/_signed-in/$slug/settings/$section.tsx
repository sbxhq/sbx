import { allows } from "@sbx/contract";
import { noop } from "@tanstack/react-query";
import { createFileRoute, notFound, redirect, rootRouteId } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { apiKeysQuery } from "../../../../account/use-api-keys.ts";
import { currentAccountQuery } from "../../../../account/use-current-account.ts";
import { gitHubAppQuery } from "../../../../account/use-github-app.ts";
import { signInMethodsQuery } from "../../../../account/use-sign-in-methods.ts";
import { agentAccountsQuery } from "../../../../agents/use-agent-accounts.ts";
import { agentVendorsQuery } from "../../../../agents/use-agent-vendors.ts";
import { billingQuery } from "../../../../billing/use-billing.ts";
import { connectionsQuery } from "../../../../connections/use-connections.ts";
import { providersQuery } from "../../../../connections/use-providers.ts";
import { webhooksQuery } from "../../../../connections/use-webhooks.ts";
import { deadLettersQuery } from "../../../../dead-letters/use-dead-letters.ts";
import { prefetchMembers } from "../../../../people/use-members.ts";
import { serviceAccountsQuery } from "../../../../services/use-service-accounts.ts";
import { servicesQuery } from "../../../../services/use-services.ts";
import { isSettingsSection } from "../../../../settings/settings-sections.ts";
import { SettingsPage } from "../../../../settings/settings-page.tsx";
import { PagePending } from "../../../../shared/page-pending.tsx";

export const Route = createFileRoute("/_signed-in/$slug/settings/$section")({
  params: {
    parse: ({ section }) => {
      if (!isSettingsSection(section)) throw notFound({ routeId: rootRouteId });
      return { section };
    },
  },
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({
      /** Better Auth's code when linking GitHub failed. */
      error: Schema.optional(Schema.String),
      /** Set by the payment provider's checkout when it sends the person back after paying. */
      checkout: Schema.optional(Schema.Literal("succeeded")),
    }),
  ),
  // Each section's data, so a section opened from the settings' sidebar finds it read. The account
  // is awaited: the sidebar's sections depend on the role and the team, and drawn without them they
  // would move once it arrives. It's cached after the first visit.
  loader: async ({ context: { queryClient }, params: { slug, section } }) => {
    if (section === "providers") {
      void queryClient.query(connectionsQuery).catch(noop);
      void queryClient.query(providersQuery).catch(noop);
      void queryClient.query(webhooksQuery).catch(noop);
      void queryClient.query(deadLettersQuery).catch(noop);
    }
    if (section === "services") {
      void queryClient.query(servicesQuery).catch(noop);
      void queryClient.query(serviceAccountsQuery).catch(noop);
      void queryClient.query(deadLettersQuery).catch(noop);
    }
    if (section === "billing") void queryClient.query(billingQuery).catch(noop);
    if (section === "profile") {
      void queryClient.query(gitHubAppQuery).catch(noop);
      void queryClient.query(signInMethodsQuery).catch(noop);
      void queryClient.query(apiKeysQuery).catch(noop);
    }
    if (section === "coding-agents") {
      void queryClient.query(agentVendorsQuery).catch(noop);
      void queryClient.query(agentAccountsQuery).catch(noop);
    }
    if (section === "people") void prefetchMembers(queryClient);
    const currentAccount = await queryClient.query({ ...currentAccountQuery, staleTime: "static" });
    // The settings' sidebar's rule: Billing only for who manages it, People only in a team. A link
    // to one the person doesn't have opens the first section instead.
    const shown =
      (section !== "billing" || allows(currentAccount.role, "manageBilling")) &&
      (section !== "people" || !currentAccount.currentOrganization.personal);
    if (!shown) {
      throw redirect({
        to: "/$slug/settings/$section",
        params: { slug, section: "providers" },
        replace: true,
      });
    }
  },
  // A first visit waits for the account; the shell draws the page's place meanwhile.
  pendingComponent: PagePending,
  pendingMs: 200,
  component: SettingsRoute,
});

function SettingsRoute() {
  const { section } = Route.useParams();
  return <SettingsPage section={section} />;
}
