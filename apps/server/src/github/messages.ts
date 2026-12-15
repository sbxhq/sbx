import * as Schema from "effect/Schema";

import { GitHubRepositoryFacts } from "../repository/RepositorySync.ts";
import { PullRequest } from "./fields.ts";
import { OutboxJob } from "../outbox/OutboxJob.ts";

/** What sbx does for a delivery to its App's webhook, or for the hourly reconcile. */
export const GitHubEvent = Schema.TaggedUnion({
  InstallationChanged: { installationId: Schema.Int },
  InstallationDeleted: { installationId: Schema.Int },
  RepositoryChanged: { installationId: Schema.Int, facts: GitHubRepositoryFacts },
  RepositoryDeleted: { installationId: Schema.Int, githubRepositoryId: Schema.Int },
  AuthorizationRevoked: { githubUserId: Schema.Int },
  DefaultBranchPushed: {
    githubRepositoryId: Schema.Int,
    defaultBranch: Schema.String,
    head: Schema.String,
  },
  /**
   * `labeledBy`: who added the preview label, when that is what changed; `pushedBy`: who pushed
   * its head, when a push is what changed.
   */
  PullRequestChanged: {
    githubRepositoryId: Schema.Int,
    pullRequest: PullRequest,
    labeledBy: Schema.NullOr(Schema.Int),
    pushedBy: Schema.NullOr(Schema.Int),
  },
});
export type GitHubEvent = typeof GitHubEvent.Type;

/** Serialize deliveries for the same installation, person or repository in arrival order. */
export const githubKeyOf = (gitHubEvent: GitHubEvent) =>
  GitHubEvent.match(gitHubEvent, {
    InstallationChanged: ({ installationId }) => `installation:${installationId}`,
    InstallationDeleted: ({ installationId }) => `installation:${installationId}`,
    RepositoryChanged: ({ facts }) => `repository:${facts.githubId}`,
    RepositoryDeleted: ({ githubRepositoryId }) => `repository:${githubRepositoryId}`,
    AuthorizationRevoked: ({ githubUserId }) => `user:${githubUserId}`,
    DefaultBranchPushed: ({ githubRepositoryId }) => `repository:${githubRepositoryId}`,
    PullRequestChanged: ({ githubRepositoryId }) => `repository:${githubRepositoryId}`,
  });

export const GitHubApply = Schema.Struct({ gitHubEvent: GitHubEvent });

export const GitHubApplyJob = OutboxJob("GitHubApply", GitHubApply);
