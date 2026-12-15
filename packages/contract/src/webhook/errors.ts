import * as Schema from "effect/Schema";

import { WebhookId } from "../ids.ts";

/** The organization has no such webhook. */
export class WebhookNotFound extends Schema.TaggedError<WebhookNotFound>()(
  "WebhookNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** The provider's webhook is set up another way: sbx registers it, the operator does, or none. */
export class WebhookSetupNotOffered extends Schema.TaggedError<WebhookSetupNotOffered>()(
  "WebhookSetupNotOffered",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** sbx is still registering or removing the webhook; try again once it's done. */
export class WebhookBusy extends Schema.TaggedError<WebhookBusy>()(
  "WebhookBusy",
  { webhookId: WebhookId, message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** A bad signature, a delivery too old, or no secret for the webhook; sending it again won't help. */
export class WebhookEventNotVerified extends Schema.TaggedError<WebhookEventNotVerified>()(
  "WebhookEventNotVerified",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}
