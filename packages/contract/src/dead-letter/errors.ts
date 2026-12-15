import * as Schema from "effect/Schema";

export class DeadLetterNotFound extends Schema.TaggedError<DeadLetterNotFound>()(
  "DeadLetterNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}
