import { createFileRoute, redirect } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { pathInsideApp } from "../../../account/auth-client.ts";
import { RepositoriesCard } from "../../../repositories/repositories-card.tsx";

export const Route = createFileRoute("/_signed-in/repositories/")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({
      /** Opens the add dialog, as when linking GitHub from it comes back. */
      add: Schema.optional(Schema.Literal("repository")),
      /** GitHub's, when it sends someone back from installing sbx's App or saving its repositories. */
      setup_action: Schema.optional(Schema.String),
      /** The page sbx's link to GitHub came from (`githubInstallUrl`), which GitHub passes back. */
      state: Schema.optional(Schema.String),
    }),
  ),
  // Someone who started on GitHub has no state, and gets the plain list.
  beforeLoad: ({ search }) => {
    if (search.setup_action === undefined) return;
    throw redirect({ href: pathInsideApp(search.state ?? "/repositories"), replace: true });
  },
  component: RepositoriesPage,
});

function RepositoriesPage() {
  const search = Route.useSearch();
  return (
    <main>
      <RepositoriesCard adding={search.add !== undefined} />
    </main>
  );
}
