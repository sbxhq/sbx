import * as Schema from "effect/Schema";

/** What sbx reads of a repository GitHub answers. `permissions` comes only with a person's token. */
export const GitHubRepository = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  owner: Schema.Struct({ login: Schema.String }),
  private: Schema.Boolean,
  default_branch: Schema.String,
  pushed_at: Schema.NullOr(Schema.String),
  permissions: Schema.optional(Schema.Struct({ push: Schema.Boolean })),
});
export type GitHubRepository = typeof GitHubRepository.Type;

/** As both the pulls API and the `pull_request` event describe one. */
export const PullRequest = Schema.Struct({
  number: Schema.Int,
  state: Schema.Literals(["open", "closed"]),
  user: Schema.NullOr(Schema.Struct({ id: Schema.Int, login: Schema.String })),
  labels: Schema.Array(Schema.Struct({ name: Schema.String })),
  /** `repo` is none when the fork it came from was deleted. */
  head: Schema.Struct({
    ref: Schema.String,
    sha: Schema.String,
    repo: Schema.NullOr(Schema.Struct({ id: Schema.Int })),
  }),
  base: Schema.Struct({ repo: Schema.Struct({ id: Schema.Int }) }),
});
export type PullRequest = typeof PullRequest.Type;

export const DeploymentState = Schema.Literals([
  "in_progress",
  "success",
  "failure",
  "error",
  "inactive",
]);
export type DeploymentState = typeof DeploymentState.Type;

const Access = Schema.Literals(["read", "write"]);

/** What an installation token may do; the App must hold each permission to grant it. */
export const InstallationPermissions = Schema.Struct({
  contents: Schema.optionalKey(Access),
  metadata: Schema.optionalKey(Schema.Literal("read")),
  pull_requests: Schema.optionalKey(Access),
  issues: Schema.optionalKey(Access),
  deployments: Schema.optionalKey(Access),
  actions: Schema.optionalKey(Schema.Literal("read")),
  checks: Schema.optionalKey(Schema.Literal("read")),
  statuses: Schema.optionalKey(Schema.Literal("read")),
});
export type InstallationPermissions = typeof InstallationPermissions.Type;

/** What a person's token narrowed to one repository may do there; within what they and the App may. */
export const UserPermissions = Schema.Struct({
  ...InstallationPermissions.fields,
  workflows: Schema.optionalKey(Schema.Literal("write")),
});
export type UserPermissions = typeof UserPermissions.Type;
