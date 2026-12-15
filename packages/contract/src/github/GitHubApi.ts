import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { BranchName, RepositoryName, RepositoryOwner } from "../repository/fields.ts";
import { GitHubEventNotVerified, GitHubLinkBroken, GitHubNotLinked } from "./errors.ts";

/** sbx's GitHub App, whose page installs it: `https://github.com/apps/<slug>`. */
export const GitHubApp = Schema.Struct({ slug: Schema.String });
export type GitHubApp = typeof GitHubApp.Type;

/** The GitHub user a person's sandboxes act as, as GitHub names them now. */
export const LinkedGitHubAccount = Schema.Struct({
  login: Schema.String,
  name: Schema.NullOr(Schema.String),
  avatarUrl: Schema.String,
});
export type LinkedGitHubAccount = typeof LinkedGitHubAccount.Type;

/**
 * A repository the person found. `installationId` is the App's installation that reaches it, or none
 * for one sbx clones anonymously (public) or can't reach (private, the App not installed there).
 * Adding a private one needs `installationId` and `canPush`.
 */
export const GitHubRepositoryMatch = Schema.Struct({
  githubId: Schema.Int,
  owner: RepositoryOwner,
  name: RepositoryName,
  defaultBranch: BranchName,
  private: Schema.Boolean,
  installationId: Schema.NullOr(Schema.Int),
  canPush: Schema.Boolean,
  pushedAt: Schema.NullOr(Schema.Date),
});
export type GitHubRepositoryMatch = typeof GitHubRepositoryMatch.Type;

export class GitHubApi extends HttpApiGroup.make("github")
  .add(
    HttpApiEndpoint.get("getLinkedGitHubAccount", "/account", {
      success: LinkedGitHubAccount,
      error: [GitHubNotLinked, GitHubLinkBroken],
    }),
    // An empty query lists what the person reaches, read anew; typing matches it by name. Without a
    // linked account, only `owner/name` or a GitHub URL of a public repository is found.
    HttpApiEndpoint.get("searchGitHubRepositories", "/repositories", {
      query: { query: Schema.optionalKey(Schema.String) },
      success: Schema.Array(GitHubRepositoryMatch),
      error: GitHubLinkBroken,
    }),
  )
  .middleware(Authentication)
  // After the middleware, so no session: the sign-in page asks whether to offer GitHub.
  .add(HttpApiEndpoint.get("getGitHubApp", "/app", { success: Schema.NullOr(GitHubApp) }))
  // The App's webhook: GitHub's signature over the raw body authenticates it, so it has no payload
  // schema. 500 when sbx couldn't apply it, which GitHub's delivery log shows for redelivering.
  .add(HttpApiEndpoint.post("receiveGitHubEvent", "/events", { error: GitHubEventNotVerified }))
  .prefix("/api/github") {}
