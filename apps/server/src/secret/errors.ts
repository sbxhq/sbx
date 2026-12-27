import * as Schema from "effect/Schema";

import { CallFailure } from "../external/calls.ts";

/** A call to Infisical that it refused, didn't answer in time, or its open circuit stopped. */
export class InfisicalError extends Schema.TaggedError<InfisicalError>()("InfisicalError", {
  operation: Schema.String,
  failure: CallFailure,
  retryable: Schema.Boolean,
  message: Schema.String,
  /** With `circuit-open`: how long until Infisical is tried again. */
  retryAfterMilliseconds: Schema.optional(Schema.Finite),
}) {}

/** An approval policy covers sbx's identity: the write waits until a person approves it. */
export class InfisicalApprovalRequired extends Schema.TaggedError<InfisicalApprovalRequired>()(
  "InfisicalApprovalRequired",
  { message: Schema.String },
) {}

export const isInfisicalNotFound = <E>(error: E): error is E & InfisicalError =>
  error instanceof InfisicalError && error.failure === "not-found";
