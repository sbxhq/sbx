import { noop } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { pathInsideApp } from "../../../../account/auth-client.ts";
import { connectionsQuery } from "../../../../connections/use-connections.ts";
import { RepositoriesPage } from "../../../../repositories/repositories-page.tsx";

export const Route = createFileRoute("/_signed-in/$slug/repositories/")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({
      /** Opens the add dialog, as when linking GitHub from it comes back. */
      add: Schema.optional(Schema.Literal("repository")),
      /** GitHub's, when it sends someone back from installing sbx's App. */
      setup_action: Schema.optional(Schema.String),
      /** The page sbx's link to GitHub came from, which GitHub passes back. */
      state: Schema.optional(Schema.String),
    }),
  ),
  beforeLoad: ({ search, params }) => {
    if (search.setup_action === undefined) return;
    throw redirect({
      href: pathInsideApp(search.state ?? `/${params.slug}/repositories`),
      replace: true,
    });
  },
  loader: ({ context }) => void context.queryClient.query(connectionsQuery).catch(noop),
  component: RepositoriesRoute,
});

function RepositoriesRoute() {
  const search = Route.useSearch();
  return <RepositoriesPage adding={search.add !== undefined} />;
}
