import * as Schema from "effect/Schema";

/** The repository page's tabs; the open one is the `tab` search parameter, Recipe when none. */
export const RepositoryTabs = {
  Recipe: "recipe",
  EnvironmentVariables: "environment-variables",
  Previews: "previews",
  PullRequests: "pull-requests",
} as const;

export const RepositoryTab = Schema.Literals(Object.values(RepositoryTabs));
export type RepositoryTab = typeof RepositoryTab.Type;

export const RepositorySearch = Schema.toStandardSchemaV1(
  Schema.Struct({ tab: Schema.optional(RepositoryTab) }),
);
