import * as Schema from "effect/Schema";

import { AgentVendorId } from "./fields.ts";

export class AgentAccountNotFound extends Schema.TaggedError<AgentAccountNotFound>()(
  "AgentAccountNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** A member has one account per vendor in each organization. */
export class AgentAccountAlreadyAdded extends Schema.TaggedError<AgentAccountAlreadyAdded>()(
  "AgentAccountAlreadyAdded",
  { vendorId: AgentVendorId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The key can't be the vendor's, so sbx didn't save it. */
export class AgentAccountKeyRejected extends Schema.TaggedError<AgentAccountKeyRejected>()(
  "AgentAccountKeyRejected",
  { vendorId: AgentVendorId, message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** The request didn't carry the controllers container's key, or this server has none. */
export class ControllersKeyRefused extends Schema.TaggedError<ControllersKeyRefused>()(
  "ControllersKeyRefused",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

/** The session's type names none of the organization's repositories; the message lists them. */
export class AgentSessionTypeUnknown extends Schema.TaggedError<AgentSessionTypeUnknown>()(
  "AgentSessionTypeUnknown",
  { sessionType: Schema.NullOr(Schema.String), message: Schema.String },
  { httpApiStatus: 422 },
) {}

/**
 * The session's sandbox can't start right now (its provider is down, the plan's running sandboxes
 * are all in use, the provider didn't answer); asking again later may work, so a vendor retries.
 */
export class AgentSessionNotStartedYet extends Schema.TaggedError<AgentSessionNotStartedYet>()(
  "AgentSessionNotStartedYet",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

/** The link expired, was used, or its team isn't one the person is in. */
export class AgentLinkNotFound extends Schema.TaggedError<AgentLinkNotFound>()(
  "AgentLinkNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/**
 * The session's sandbox couldn't start, or the vendor's runner didn't start in it; the message says
 * why. Asking for the session again tries again.
 */
export class AgentSessionNotStarted extends Schema.TaggedError<AgentSessionNotStarted>()(
  "AgentSessionNotStarted",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}
