import * as Schema from "effect/Schema";

import { CallFailure } from "../external/calls.ts";

export class PolarError extends Schema.TaggedError<PolarError>()("PolarError", {
  operation: Schema.String,
  failure: CallFailure,
  retryable: Schema.Boolean,
  message: Schema.String,
  /** With `circuit-open`: how long until Polar is tried again. */
  retryAfterMilliseconds: Schema.optional(Schema.Finite),
}) {}
