import * as Schema from "effect/Schema";

import { SandboxAction, SandboxState } from "./states.ts";

export class SandboxNotFound extends Schema.TaggedError<SandboxNotFound>()(
  "SandboxNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

export class SandboxActionNotAllowed extends Schema.TaggedError<SandboxActionNotAllowed>()(
  "SandboxActionNotAllowed",
  { action: SandboxAction, state: SandboxState, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** A sandbox credential sbx didn't make, or one of a sandbox that is gone or going. */
export class SandboxCredentialRefused extends Schema.TaggedError<SandboxCredentialRefused>()(
  "SandboxCredentialRefused",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}
