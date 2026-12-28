import * as Schema from "effect/Schema";

export class FeedbackNotSent extends Schema.TaggedError<FeedbackNotSent>()(
  "FeedbackNotSent",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}
