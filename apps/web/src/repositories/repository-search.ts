import type { RepositoryDetails } from "@sbx/contract";
import * as Schema from "effect/Schema";

/**
 * The repository page's tabs; the open one is the `tab` search parameter. Without one, a repository
 * that isn't set up opens on Set up, any other on Sandboxes.
 */
export const RepositoryTab = Schema.Literals([
  "setup",
  "sandboxes",
  "recipe",
  "variables",
  "settings",
]);
export type RepositoryTab = typeof RepositoryTab.Type;

export const RepositorySearch = Schema.toStandardSchemaV1(
  Schema.Struct({ tab: Schema.optional(RepositoryTab) }),
);

/**
 * The tab that opens: the one asked for, else Set up until the recipe is saved and Sandboxes after.
 * Set up stays open to someone who follows the setup, whose services and sandbox come after the
 * recipe; anyone else it sends to Sandboxes once the recipe is saved.
 */
export const openTabOf = (
  repositoryTab: RepositoryTab | undefined,
  repositoryDetails: RepositoryDetails | undefined,
  followed: boolean,
): RepositoryTab => {
  const recipeMissing = repositoryDetails?.recipeSavedAt === null;
  if (recipeMissing && repositoryTab === undefined) return "setup";
  if (!recipeMissing && !followed && repositoryTab === "setup") return "sandboxes";
  return repositoryTab ?? "sandboxes";
};
