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
 * Set up once the recipe is saved opens Sandboxes.
 */
export const openTabOf = (
  repositoryTab: RepositoryTab | undefined,
  repositoryDetails: RepositoryDetails | undefined,
): RepositoryTab => {
  const settingUp = repositoryDetails?.recipeSavedAt === null;
  if (settingUp && repositoryTab === undefined) return "setup";
  if (!settingUp && repositoryTab === "setup") return "sandboxes";
  return repositoryTab ?? "sandboxes";
};
