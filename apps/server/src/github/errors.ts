import * as Schema from "effect/Schema";

import { CallFailure } from "../external/calls.ts";

export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", {
  operation: Schema.String,
  failure: CallFailure,
  retryable: Schema.Boolean,
  message: Schema.String,
  /** With `circuit-open`: how long until GitHub is tried again. */
  retryAfterMilliseconds: Schema.optional(Schema.Finite),
}) {}
