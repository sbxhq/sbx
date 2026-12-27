import * as Schema from "effect/Schema";

/**
 * A sandbox whose processes can't be read now: it isn't running, its recipe starts none, or its VM
 * started before sbx could read them (a restart brings that).
 */
export class ProcessesUnavailable extends Schema.TaggedError<ProcessesUnavailable>()(
  "ProcessesUnavailable",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** Someone the sandbox doesn't let in (`letsIn`): its processes' logs are its creator's. */
export class ProcessesNotYours extends Schema.TaggedError<ProcessesNotYours>()(
  "ProcessesNotYours",
  { message: Schema.String },
  { httpApiStatus: 403 },
) {}
