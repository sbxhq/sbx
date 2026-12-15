import * as Schema from "effect/Schema";

export class InvitationNotFound extends Schema.TaggedError<InvitationNotFound>()(
  "InvitationNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}
