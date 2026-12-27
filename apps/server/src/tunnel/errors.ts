import * as Schema from "effect/Schema";

import { CallFailure } from "../external/calls.ts";

/** A call to Cloudflare for a tunnel failed; the sandbox's previews then go through the provider. */
export class TunnelError extends Schema.TaggedError<TunnelError>()("TunnelError", {
  operation: Schema.String,
  failure: CallFailure,
  retryable: Schema.Boolean,
  message: Schema.String,
  retryAfterMilliseconds: Schema.optional(Schema.Finite),
}) {}
