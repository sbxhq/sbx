import * as Schema from "effect/Schema";

/** The person hasn't linked a GitHub account, or this sbx has no GitHub App. */
export class GitHubNotLinked extends Schema.TaggedError<GitHubNotLinked>()(
  "GitHubNotLinked",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/**
 * GitHub refused the person's token or its renewal (revoked on GitHub, or unused for six months):
 * signing in with GitHub again links it anew.
 */
export class GitHubLinkBroken extends Schema.TaggedError<GitHubLinkBroken>()(
  "GitHubLinkBroken",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** A delivery to sbx's GitHub App webhook whose signature isn't the App's webhook secret's. */
export class GitHubEventNotVerified extends Schema.TaggedError<GitHubEventNotVerified>()(
  "GitHubEventNotVerified",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}
