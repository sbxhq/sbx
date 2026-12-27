import * as Schema from "effect/Schema";

/** Better Auth rejected a call sbx made to it; sbx treats it as a defect. */
export class BetterAuthCallFailed extends Schema.TaggedError<BetterAuthCallFailed>()(
  "BetterAuthCallFailed",
  { cause: Schema.Defect() },
) {}

/** Closing Better Auth's node-postgres pool failed. */
export class AuthPoolCloseFailed extends Schema.TaggedError<AuthPoolCloseFailed>()(
  "AuthPoolCloseFailed",
  { cause: Schema.Defect() },
) {}
